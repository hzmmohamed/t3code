import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { drivingModeSendsSpoken, drivingModeToggleDisabled } from "./drivingMode";

/** Driving mode as saved on this device, and whether its switch can be flipped. */
export function useDrivingMode() {
  const result = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = AsyncResult.isSuccess(result) ? result.value : undefined;
  return {
    drivingMode: preferences?.drivingMode === true,
    /** Messages sent now are marked spoken. */
    active: drivingModeSendsSpoken(preferences),
    disabled: drivingModeToggleDisabled(preferences),
    setDrivingMode: (drivingMode: boolean) => void savePreferences({ drivingMode }),
  };
}

/** Read at enqueue: the outbox keeps the flag, so delivery later sends what the tap meant. */
export function spokenMessageFlag(): { readonly spoken?: true } {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  return drivingModeSendsSpoken(AsyncResult.isSuccess(result) ? result.value : undefined)
    ? { spoken: true }
    : {};
}
