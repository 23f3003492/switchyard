import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  const icons = [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }];
  return {
    id: "/", name: "Switchyard", short_name: "Switchyard", description: "Forward Telegram messages by your own rules.",
    start_url: "/", display: "standalone", background_color: "#eef1f4", theme_color: "#eef1f4",
    icons: [...icons, { src: "/icon-512.png", sizes: "512x512", type: "image/png" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }],
    // Long-press the home screen icon on Android to reach these.
    shortcuts: [
      { name: "Turn forwarding on", short_name: "Turn on", url: "/?power=on", icons },
      { name: "Turn forwarding off", short_name: "Turn off", url: "/?power=off", icons },
      { name: "New rule", url: "/#/rules/new", icons },
    ],
  };
}
