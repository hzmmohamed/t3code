import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts";

import type { Preferences } from "../../persistence/mobile-preferences";

type DrivingPreferences = Pick<Preferences, "drivingMode" | "readAloud">;

/**
 * Whether a message sent now asks the agent for a spoken reply. Driving mode needs a speech
 * provider, so turning read aloud off ends it for sending too.
 */
export function drivingModeSendsSpoken(
  preferences: DrivingPreferences | null | undefined,
): boolean {
  return (
    preferences?.drivingMode === true &&
    (preferences.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS).provider !== "off"
  );
}

/** Off without a speech provider it cannot be turned on; once on, it can always be turned off. */
export function drivingModeToggleDisabled(
  preferences: DrivingPreferences | null | undefined,
): boolean {
  return (
    preferences?.drivingMode !== true &&
    (preferences?.readAloud ?? DEFAULT_READ_ALOUD_SETTINGS).provider === "off"
  );
}
