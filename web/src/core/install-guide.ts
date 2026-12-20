export type InstallGuide = "none" | "ios" | "browser-menu";

export type InstallContext = {
  userAgent: string;
  maxTouchPoints: number;
  touchScreen: boolean;
  installed: boolean;
  embedded: boolean;
  alreadyOffered: boolean;
};

export function isIosBrowser(userAgent: string, maxTouchPoints: number) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  const iPadAskingForDesktopSite =
    /Macintosh/.test(userAgent) && maxTouchPoints > 1;
  return iPadAskingForDesktopSite;
}

export function installGuideFor(context: InstallContext): InstallGuide {
  if (context.installed || context.embedded || context.alreadyOffered)
    return "none";
  if (isIosBrowser(context.userAgent, context.maxTouchPoints)) return "ios";
  return context.touchScreen ? "browser-menu" : "none";
}
