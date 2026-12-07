import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts";
import { afterEach, expect, it } from "vite-plus/test";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../hooks/useSettings";
import { spokenMessageFlag } from "./spokenMessageFlag";

afterEach(() => __resetClientSettingsPersistenceForTests());

const withSettings = (drivingMode: boolean, provider: "system" | "off") =>
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    drivingMode,
    readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, provider },
  });

it.each([
  [true, "system", { spoken: true }],
  [true, "off", {}],
  [false, "system", {}],
] as const)("driving mode %s with read aloud %s sends %j", (drivingMode, provider, expected) => {
  withSettings(drivingMode, provider);
  expect(spokenMessageFlag()).toEqual(expected);
});
