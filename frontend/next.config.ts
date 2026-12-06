import path from "path";
import type { NextConfig } from "next";

const isMobileApkBuild = process.env.NEXT_PUBLIC_STUDIOFLOW_MOBILE_APK === "1";

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  productionBrowserSourceMaps: false,
  images: {
    unoptimized: true,
  },
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  webpack: (config) => {
    if (isMobileApkBuild) {
      config.resolve = config.resolve || {};
      config.resolve.alias = {
        ...(config.resolve.alias || {}),
        "@/components/DesktopStudioShell": path.resolve(
          process.cwd(),
          "src/components/mobile/MobileOnlyDesktopStub.tsx"
        ),
      };
    }
    return config;
  },
};

export default nextConfig;
