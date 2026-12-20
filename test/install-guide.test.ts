import { describe, expect, test } from "bun:test";
import {
  installGuideFor,
  type InstallContext,
} from "../web/src/core/install-guide";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP_SITE =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const firstVisitOnAndroid: InstallContext = {
  userAgent: ANDROID_CHROME,
  maxTouchPoints: 5,
  touchScreen: true,
  installed: false,
  embedded: false,
  alreadyOffered: false,
};

describe("installGuideFor", () => {
  test("offers installing from the browser menu on a phone's first visit", () => {
    expect(installGuideFor(firstVisitOnAndroid)).toBe("browser-menu");
  });

  test("explains the Share sheet on iPhone and iPad", () => {
    expect(
      installGuideFor({ ...firstVisitOnAndroid, userAgent: IPHONE_SAFARI }),
    ).toBe("ios");
    expect(
      installGuideFor({ ...firstVisitOnAndroid, userAgent: IPAD_DESKTOP_SITE }),
    ).toBe("ios");
  });

  test("leaves a Mac with a mouse alone", () => {
    expect(
      installGuideFor({
        ...firstVisitOnAndroid,
        userAgent: IPAD_DESKTOP_SITE,
        maxTouchPoints: 0,
        touchScreen: false,
      }),
    ).toBe("none");
  });

  test("offers it only once, and never inside the installed app or a frame", () => {
    expect(
      installGuideFor({ ...firstVisitOnAndroid, alreadyOffered: true }),
    ).toBe("none");
    expect(installGuideFor({ ...firstVisitOnAndroid, installed: true })).toBe(
      "none",
    );
    expect(installGuideFor({ ...firstVisitOnAndroid, embedded: true })).toBe(
      "none",
    );
  });
});
