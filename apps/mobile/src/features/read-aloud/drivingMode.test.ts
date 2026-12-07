import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { drivingModeSendsSpoken, drivingModeToggleDisabled } from "./drivingMode";

const speaking = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" as const };
const silent = { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "off" as const };

describe("driving mode", () => {
  it("marks messages spoken only while it is on and replies can be read aloud", () => {
    expect(drivingModeSendsSpoken({ drivingMode: true, readAloud: speaking })).toBe(true);
    expect(drivingModeSendsSpoken({ drivingMode: false, readAloud: speaking })).toBe(false);
    expect(drivingModeSendsSpoken({ readAloud: speaking })).toBe(false);
    expect(drivingModeSendsSpoken({ drivingMode: true, readAloud: silent })).toBe(false);
    expect(drivingModeSendsSpoken(undefined)).toBe(false);
  });

  it("can be turned on only with a speech provider, but can always be turned off", () => {
    expect(drivingModeToggleDisabled({ drivingMode: false, readAloud: silent })).toBe(true);
    expect(drivingModeToggleDisabled({ readAloud: silent })).toBe(true);
    expect(drivingModeToggleDisabled({ drivingMode: true, readAloud: silent })).toBe(false);
    expect(drivingModeToggleDisabled({ drivingMode: false, readAloud: speaking })).toBe(false);
  });
});
