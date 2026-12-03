"""
PyTorch implementation of BTC (Bi-Directional Transformer for Musical Chord Recognition,
Park et al., ISMIR 2019) configured for the 170-class large vocabulary (`large_voca`).

All torch imports are kept inside functions/builders or loaded lazily by the analysis
worker so FastAPI startup stays sub-second.
"""

from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Any, Optional
import urllib.request

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from app.config import MODELS_BTC_DIR, ensure_storage_dirs

logger = logging.getLogger("studioflow.btc")

BTC_WEIGHTS_URLS = [
    "https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/master/test/btc_model_large_voca.pt",
    "https://github.com/jayg996/BTC-ISMIR19/raw/master/test/btc_model_large_voca.pt",
]
BTC_WEIGHTS_FILENAME = "btc_model_large_voca.pt"

# Exact BTC-ISMIR19 large_voca 170-class label ordering (mir_eval_modules.py)
BTC_ROOT_LIST = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
BTC_QUALITY_LIST = [
    "min",
    "maj",
    "dim",
    "aug",
    "min6",
    "maj6",
    "min7",
    "minmaj7",
    "maj7",
    "7",
    "dim7",
    "hdim7",
    "sus2",
    "sus4",
]
BTC_QUALITY_DISPLAY = {
    "min": "m",
    "maj": "",
    "dim": "dim",
    "aug": "aug",
    "min6": "m6",
    "maj6": "6",
    "min7": "m7",
    "minmaj7": "mMaj7",
    "maj7": "maj7",
    "7": "7",
    "dim7": "dim7",
    "hdim7": "m7b5",
    "sus2": "sus2",
    "sus4": "sus4",
}

BTC_CONFIG: dict[str, Any] = {
    "feature_size": 144,
    "timestep": 108,
    "num_chords": 170,
    "input_dropout": 0.2,
    "layer_dropout": 0.2,
    "attention_dropout": 0.2,
    "relu_dropout": 0.2,
    "num_layers": 8,
    "num_heads": 4,
    "hidden_size": 128,
    "total_key_depth": 128,
    "total_value_depth": 128,
    "filter_size": 128,
    "probs_out": True,
}

# Audio feature extraction constants matching BTC-ISMIR19 training setup
BTC_SR = 22050
BTC_N_BINS = 144
BTC_BINS_PER_OCTAVE = 24
BTC_HOP_LENGTH = 2048
BTC_TIMESTEP = 108
BTC_FRAME_DURATION = BTC_HOP_LENGTH / float(BTC_SR)  # ~0.09288s per frame


def build_idx_to_chord_display() -> list[str]:
    """Return length-170 list mapping class index -> clean musician chord symbol."""
    labels: list[str] = [""] * 170
    for idx in range(168):
        root = BTC_ROOT_LIST[idx // 14]
        qual = BTC_QUALITY_LIST[idx % 14]
        labels[idx] = f"{root}{BTC_QUALITY_DISPLAY[qual]}"
    labels[168] = "X"
    labels[169] = "N"
    return labels


IDX_TO_CHORD_DISPLAY = build_idx_to_chord_display()


def _gen_bias_mask(max_length: int) -> torch.Tensor:
    np_mask = np.triu(np.full([max_length, max_length], -np.inf, dtype=np.float32), 1)
    return torch.from_numpy(np_mask).unsqueeze(0).unsqueeze(1)


def _gen_timing_signal(
    length: int,
    channels: int,
    min_timescale: float = 1.0,
    max_timescale: float = 1.0e4,
) -> torch.Tensor:
    position = np.arange(length, dtype=np.float32)
    num_timescales = channels // 2
    log_timescale_increment = math.log(float(max_timescale) / float(min_timescale)) / (
        float(num_timescales) - 1.0
    )
    inv_timescales = min_timescale * np.exp(
        np.arange(num_timescales, dtype=np.float32) * -log_timescale_increment
    )
    scaled_time = np.expand_dims(position, 1) * np.expand_dims(inv_timescales, 0)
    signal = np.concatenate([np.sin(scaled_time), np.cos(scaled_time)], axis=1)
    signal = np.pad(
        signal,
        [[0, 0], [0, channels % 2]],
        mode="constant",
        constant_values=0.0,
    )
    signal = signal.reshape([1, length, channels]).astype(np.float32)
    return torch.from_numpy(signal)


class LayerNorm(nn.Module):
    def __init__(self, features: int, eps: float = 1e-6) -> None:
        super().__init__()
        self.gamma = nn.Parameter(torch.ones(features))
        self.beta = nn.Parameter(torch.zeros(features))
        self.eps = eps

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        mean = x.mean(-1, keepdim=True)
        std = x.std(-1, keepdim=True)
        return self.gamma * (x - mean) / (std + self.eps) + self.beta


class OutputLayer(nn.Module):
    def __init__(self, hidden_size: int, output_size: int, probs_out: bool = False) -> None:
        super().__init__()
        self.output_size = output_size
        self.output_projection = nn.Linear(hidden_size, output_size)
        self.probs_out = probs_out
        # Retained to match pretrained BTC checkpoint state_dict strictly
        self.lstm = nn.LSTM(
            input_size=hidden_size,
            hidden_size=int(hidden_size // 2),
            batch_first=True,
            bidirectional=True,
        )
        self.hidden_size = hidden_size


class SoftmaxOutputLayer(OutputLayer):
    def forward(self, hidden: torch.Tensor) -> torch.Tensor:
        logits = self.output_projection(hidden)
        if self.probs_out:
            return logits
        probs = F.softmax(logits, dim=-1)
        _, indices = torch.topk(probs, 2)
        return indices[:, :, 0]


class MultiHeadAttention(nn.Module):
    def __init__(
        self,
        input_depth: int,
        total_key_depth: int,
        total_value_depth: int,
        output_depth: int,
        num_heads: int,
        bias_mask: Optional[torch.Tensor] = None,
        dropout: float = 0.0,
        attention_map: bool = False,
    ) -> None:
        super().__init__()
        self.attention_map = attention_map
        self.num_heads = num_heads
        self.query_scale = (total_key_depth // num_heads) ** -0.5
        self.bias_mask = bias_mask

        self.query_linear = nn.Linear(input_depth, total_key_depth, bias=False)
        self.key_linear = nn.Linear(input_depth, total_key_depth, bias=False)
        self.value_linear = nn.Linear(input_depth, total_value_depth, bias=False)
        self.output_linear = nn.Linear(total_value_depth, output_depth, bias=False)
        self.dropout = nn.Dropout(dropout)

    def _split_heads(self, x: torch.Tensor) -> torch.Tensor:
        b, t, d = x.shape
        return x.view(b, t, self.num_heads, d // self.num_heads).permute(0, 2, 1, 3)

    def _merge_heads(self, x: torch.Tensor) -> torch.Tensor:
        b, h, t, d = x.shape
        return x.permute(0, 2, 1, 3).contiguous().view(b, t, h * d)

    def forward(
        self,
        queries: torch.Tensor,
        keys: torch.Tensor,
        values: torch.Tensor,
    ) -> Any:
        q = self._split_heads(self.query_linear(queries)) * self.query_scale
        k = self._split_heads(self.key_linear(keys))
        v = self._split_heads(self.value_linear(values))

        logits = torch.matmul(q, k.permute(0, 1, 3, 2))
        if self.bias_mask is not None:
            logits = logits + self.bias_mask[:, :, : logits.shape[-2], : logits.shape[-1]].to(
                device=logits.device, dtype=logits.dtype
            )

        weights = F.softmax(logits, dim=-1)
        weights = self.dropout(weights)
        contexts = self._merge_heads(torch.matmul(weights, v))
        outputs = self.output_linear(contexts)

        if self.attention_map:
            return outputs, weights
        return outputs


class Conv(nn.Module):
    def __init__(self, input_size: int, output_size: int, kernel_size: int, pad_type: str) -> None:
        super().__init__()
        padding = (
            (kernel_size - 1, 0)
            if pad_type == "left"
            else (kernel_size // 2, (kernel_size - 1) // 2)
        )
        self.pad = nn.ConstantPad1d(padding, 0)
        self.conv = nn.Conv1d(input_size, output_size, kernel_size=kernel_size, padding=0)

    def forward(self, inputs: torch.Tensor) -> torch.Tensor:
        padded = self.pad(inputs.permute(0, 2, 1))
        return self.conv(padded).permute(0, 2, 1)


class PositionwiseFeedForward(nn.Module):
    def __init__(
        self,
        input_depth: int,
        filter_size: int,
        output_depth: int,
        layer_config: str = "cc",
        padding: str = "both",
        dropout: float = 0.0,
    ) -> None:
        super().__init__()
        layers: list[nn.Module] = []
        sizes = (
            [(input_depth, filter_size)]
            + [(filter_size, filter_size)] * (len(layer_config) - 2)
            + [(filter_size, output_depth)]
        )
        for lc, s in zip(list(layer_config), sizes):
            if lc == "l":
                layers.append(nn.Linear(*s))
            elif lc == "c":
                layers.append(Conv(*s, kernel_size=3, pad_type=padding))
            else:
                raise ValueError(f"Unknown layer config token: {lc}")

        self.layers = nn.ModuleList(layers)
        self.relu = nn.ReLU()
        self.dropout = nn.Dropout(dropout)

    def forward(self, inputs: torch.Tensor) -> torch.Tensor:
        x = inputs
        for layer in self.layers:
            x = self.dropout(self.relu(layer(x)))
        return x


class self_attention_block(nn.Module):
    def __init__(
        self,
        hidden_size: int,
        total_key_depth: int,
        total_value_depth: int,
        filter_size: int,
        num_heads: int,
        bias_mask: Optional[torch.Tensor] = None,
        layer_dropout: float = 0.0,
        attention_dropout: float = 0.0,
        relu_dropout: float = 0.0,
        attention_map: bool = False,
    ) -> None:
        super().__init__()
        self.attention_map = attention_map
        self.multi_head_attention = MultiHeadAttention(
            hidden_size,
            total_key_depth,
            total_value_depth,
            hidden_size,
            num_heads,
            bias_mask,
            attention_dropout,
            attention_map,
        )
        self.positionwise_convolution = PositionwiseFeedForward(
            hidden_size,
            filter_size,
            hidden_size,
            layer_config="cc",
            padding="both",
            dropout=relu_dropout,
        )
        self.dropout = nn.Dropout(layer_dropout)
        self.layer_norm_mha = LayerNorm(hidden_size)
        self.layer_norm_ffn = LayerNorm(hidden_size)

    def forward(self, inputs: torch.Tensor) -> Any:
        x_norm = self.layer_norm_mha(inputs)
        if self.attention_map:
            y, weights = self.multi_head_attention(x_norm, x_norm, x_norm)
        else:
            y = self.multi_head_attention(x_norm, x_norm, x_norm)
            weights = None

        x = self.dropout(inputs + y)
        y = self.positionwise_convolution(self.layer_norm_ffn(x))
        y = self.dropout(x + y)
        if self.attention_map:
            return y, weights
        return y


class bi_directional_self_attention(nn.Module):
    def __init__(
        self,
        hidden_size: int,
        total_key_depth: int,
        total_value_depth: int,
        filter_size: int,
        num_heads: int,
        max_length: int,
        layer_dropout: float = 0.0,
        attention_dropout: float = 0.0,
        relu_dropout: float = 0.0,
    ) -> None:
        super().__init__()
        fwd_mask = _gen_bias_mask(max_length)
        bwd_mask = torch.transpose(_gen_bias_mask(max_length), dim0=2, dim1=3)

        self.attn_block = self_attention_block(
            hidden_size,
            total_key_depth or hidden_size,
            total_value_depth or hidden_size,
            filter_size,
            num_heads,
            fwd_mask,
            layer_dropout,
            attention_dropout,
            relu_dropout,
            True,
        )
        self.backward_attn_block = self_attention_block(
            hidden_size,
            total_key_depth or hidden_size,
            total_value_depth or hidden_size,
            filter_size,
            num_heads,
            bwd_mask,
            layer_dropout,
            attention_dropout,
            relu_dropout,
            True,
        )
        self.linear = nn.Linear(hidden_size * 2, hidden_size)

    def forward(self, inputs: tuple[torch.Tensor, list[Any]]) -> tuple[torch.Tensor, list[Any]]:
        x, weights_list = inputs
        fwd_out, _ = self.attn_block(x)
        bwd_out, _ = self.backward_attn_block(x)
        y = self.linear(torch.cat((fwd_out, bwd_out), dim=2))
        return y, weights_list


class bi_directional_self_attention_layers(nn.Module):
    def __init__(
        self,
        embedding_size: int,
        hidden_size: int,
        num_layers: int,
        num_heads: int,
        total_key_depth: int,
        total_value_depth: int,
        filter_size: int,
        max_length: int = 108,
        input_dropout: float = 0.0,
        layer_dropout: float = 0.0,
        attention_dropout: float = 0.0,
        relu_dropout: float = 0.0,
    ) -> None:
        super().__init__()
        self.timing_signal = _gen_timing_signal(max_length, hidden_size)
        self.embedding_proj = nn.Linear(embedding_size, hidden_size, bias=False)
        self.self_attn_layers = nn.Sequential(
            *[
                bi_directional_self_attention(
                    hidden_size,
                    total_key_depth or hidden_size,
                    total_value_depth or hidden_size,
                    filter_size,
                    num_heads,
                    max_length,
                    layer_dropout,
                    attention_dropout,
                    relu_dropout,
                )
                for _ in range(num_layers)
            ]
        )
        self.layer_norm = LayerNorm(hidden_size)
        self.input_dropout = nn.Dropout(input_dropout)

    def forward(self, inputs: torch.Tensor) -> tuple[torch.Tensor, list[Any]]:
        x = self.embedding_proj(self.input_dropout(inputs))
        x = x + self.timing_signal[:, : inputs.shape[1], :].to(device=x.device, dtype=x.dtype)
        y, weights_list = self.self_attn_layers((x, []))
        return self.layer_norm(y), weights_list


class BTCModel(nn.Module):
    def __init__(self, config: dict[str, Any]) -> None:
        super().__init__()
        self.timestep = int(config["timestep"])
        self.probs_out = bool(config["probs_out"])
        self.self_attn_layers = bi_directional_self_attention_layers(
            config["feature_size"],
            config["hidden_size"],
            config["num_layers"],
            config["num_heads"],
            config["total_key_depth"],
            config["total_value_depth"],
            config["filter_size"],
            config["timestep"],
            config["input_dropout"],
            config["layer_dropout"],
            config["attention_dropout"],
            config["relu_dropout"],
        )
        self.output_layer = SoftmaxOutputLayer(
            hidden_size=config["hidden_size"],
            output_size=config["num_chords"],
            probs_out=self.probs_out,
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        hidden, _ = self.self_attn_layers(x)
        return self.output_layer(hidden)


def get_btc_weights_path() -> Path:
    ensure_storage_dirs()
    return MODELS_BTC_DIR / BTC_WEIGHTS_FILENAME


def ensure_btc_weights() -> Path:
    """Return cached local BTC 170-class checkpoint path, downloading once if missing."""
    dest = get_btc_weights_path()
    if dest.exists() and dest.stat().st_size > 1_000_000:
        return dest

    tmp_part = dest.with_suffix(".pt.part")
    last_err: Optional[Exception] = None
    for url in BTC_WEIGHTS_URLS:
        try:
            logger.info("Downloading BTC 170-class weights to %s ...", dest)
            req = urllib.request.Request(
                url,
                headers={"User-Agent": "StudioFlow/0.3 (Offline Musician Suite)"},
            )
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read()
            if len(data) < 1_000_000:
                raise RuntimeError(f"Downloaded BTC checkpoint too small ({len(data)} bytes).")
            tmp_part.write_bytes(data)
            tmp_part.replace(dest)
            logger.info("Cached BTC 170-class weights locally (%.1f MB).", len(data) / 1e6)
            return dest
        except Exception as exc:
            last_err = exc
            tmp_part.unlink(missing_ok=True)
            logger.warning("BTC weights download attempt failed (%s): %s", url, exc)

    raise RuntimeError(f"Could not download BTC 170-class weights: {last_err}")


def load_btc_large_voca(device: torch.device) -> tuple[BTCModel, float, float]:
    """Load pretrained BTC 170-class model and normalization (mean, std) onto target device."""
    ckpt_path = ensure_btc_weights()
    checkpoint = torch.load(str(ckpt_path), map_location=device, weights_only=False)
    mean = float(checkpoint["mean"])
    std = float(checkpoint["std"])

    model = BTCModel(BTC_CONFIG)
    model.load_state_dict(checkpoint["model"], strict=True)
    model.to(device)
    model.eval()
    return model, mean, std


def extract_btc_cqt_features(audio_path: Path) -> tuple[np.ndarray, float]:
    """
    Compute 144-bin log-CQT features matching BTC-ISMIR19 training parameters.
    Returns (features [T, 144], duration_sec).
    """
    import librosa

    wav, sr = librosa.load(str(audio_path), sr=BTC_SR, mono=True)
    duration_sec = len(wav) / float(sr) if len(wav) > 0 else 0.0
    if len(wav) == 0:
        return np.zeros((0, BTC_N_BINS), dtype=np.float32), 0.0

    # Extract in 10-second chunks identically to official BTC audio_file_to_features
    chunk_samples = int(BTC_SR * 10.0)
    chunks: list[np.ndarray] = []
    pos = 0
    while pos < len(wav):
        segment = wav[pos : pos + chunk_samples]
        if len(segment) < BTC_HOP_LENGTH:
            break
        cqt = librosa.cqt(
            segment,
            sr=sr,
            n_bins=BTC_N_BINS,
            bins_per_octave=BTC_BINS_PER_OCTAVE,
            hop_length=BTC_HOP_LENGTH,
        )
        chunks.append(cqt)
        pos += chunk_samples

    if not chunks:
        cqt = librosa.cqt(
            wav,
            sr=sr,
            n_bins=BTC_N_BINS,
            bins_per_octave=BTC_BINS_PER_OCTAVE,
            hop_length=BTC_HOP_LENGTH,
        )
        chunks.append(cqt)

    full_cqt = np.concatenate(chunks, axis=1)
    log_cqt = np.log(np.abs(full_cqt) + 1e-6).T.astype(np.float32)  # [T, 144]
    return log_cqt, duration_sec


def predict_btc_frame_probs(
    audio_path: Path,
    model: BTCModel,
    mean: float,
    std: float,
    device: torch.device,
) -> tuple[np.ndarray, np.ndarray, float]:
    """
    Run BTC 170-class inference on an audio file using 50%-overlapping raised-cosine
    center-weighted windows so Transformer bidirectional context never drops at
    10-second chunk boundaries.
    Returns (frame_times [T], frame_probs [T, 170], duration_sec).
    """
    features, duration_sec = extract_btc_cqt_features(audio_path)
    total_frames = features.shape[0]
    if total_frames == 0:
        return np.zeros((0,), dtype=np.float32), np.zeros((0, 170), dtype=np.float32), duration_sec

    norm_features = (features - mean) / std

    # Build 50%-overlapping 108-frame windows (stride = 54 frames)
    win_len = BTC_TIMESTEP
    stride = win_len // 2

    if total_frames <= win_len:
        starts = [0]
    else:
        starts = list(range(0, total_frames - win_len + 1, stride))
        if starts[-1] + win_len < total_frames:
            starts.append(total_frames - win_len)

    windows: list[np.ndarray] = []
    for s in starts:
        chunk = norm_features[s : s + win_len]
        if chunk.shape[0] < win_len:
            pad = np.zeros((win_len - chunk.shape[0], BTC_N_BINS), dtype=np.float32)
            chunk = np.concatenate([chunk, pad], axis=0)
        windows.append(chunk)

    batched = np.stack(windows, axis=0)  # [W, 108, 144]

    # Raised-cosine center weighting: center frames with full bidirectional context
    # receive weight ~1.0 while chunk-edge frames receive minimal weight (0.15)
    t_grid = np.linspace(0.0, math.pi, win_len, dtype=np.float32)
    win_weights = (0.15 + 0.85 * np.sin(t_grid) ** 2).astype(np.float32)  # [108]

    prob_accum = np.zeros((total_frames, 170), dtype=np.float64)
    weight_accum = np.zeros((total_frames, 1), dtype=np.float64)

    with torch.inference_mode():
        # Process in batches of 16 windows to keep VRAM modest even on long tracks
        for b_start in range(0, len(starts), 16):
            batch_tensor = torch.from_numpy(batched[b_start : b_start + 16]).to(device)
            logits = model(batch_tensor)  # [B, 108, 170]
            probs = F.softmax(logits, dim=-1).detach().cpu().numpy()  # [B, 108, 170]
            for local_i, frame_start in enumerate(starts[b_start : b_start + 16]):
                valid_len = min(win_len, total_frames - frame_start)
                w_slice = win_weights[:valid_len, None]
                prob_accum[frame_start : frame_start + valid_len] += probs[local_i, :valid_len] * w_slice
                weight_accum[frame_start : frame_start + valid_len] += w_slice

    all_probs = (prob_accum / np.maximum(weight_accum, 1e-8)).astype(np.float32)
    # Renormalize strictly so every frame sums to 1.0
    row_sums = np.sum(all_probs, axis=1, keepdims=True)
    all_probs = all_probs / np.maximum(row_sums, 1e-8)

    frame_times = (np.arange(total_frames, dtype=np.float32) + 0.5) * (
        duration_sec / float(total_frames) if duration_sec > 0 else BTC_FRAME_DURATION
    )
    return frame_times, all_probs, duration_sec
