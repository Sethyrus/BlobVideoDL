import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["playwright", "ffmpeg-static"],
};

export default nextConfig;
