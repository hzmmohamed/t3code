import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useDrivingMode } from "../read-aloud/useDrivingMode";

/**
 * A one-line reminder that messages sent here ask for spoken replies, small enough to glance at
 * on a phone mount. It warns when this thread's environment cannot pass that on to the agent.
 */
export function DrivingModeBanner(props: { readonly agentNotTold: boolean }) {
  const gt = useGT();
  if (!useDrivingMode().active) return null;
  return (
    <View accessible className="flex-row flex-wrap items-center gap-x-1.5 px-4 pb-2">
      <SymbolView name="car" size={13} tintColorClassName="accent-icon-muted" />
      <AppText className="text-xs font-t3-medium text-foreground-muted">
        {gt({ context: "status: driving mode is on" })`Driving`}
      </AppText>
      {props.agentNotTold ? (
        <AppText className="text-xs text-warning-foreground">
          {gt`Agent not told you're driving`}
        </AppText>
      ) : null}
    </View>
  );
}
