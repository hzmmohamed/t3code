import { T, useGT, Var } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import {
  readServiceSettleDialogState,
  respondToServiceSettleDialog,
  subscribeServiceSettleDialogHost,
  type ServiceSettleChoice,
  type ServiceSettleRow,
} from "../serviceSettleDialog";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

/** Settling a thread with running services: Stop is chosen, Keep is one click. */
export function ServiceSettleDialogHost() {
  const state = useSyncExternalStore(
    subscribeServiceSettleDialogHost,
    readServiceSettleDialogState,
    readServiceSettleDialogState,
  );
  return (
    <AlertDialog
      open={state.status === "open"}
      onOpenChange={(open) => {
        if (!open) respondToServiceSettleDialog(null);
      }}
    >
      <AlertDialogPopup>
        {state.status === "open" ? (
          <ServiceSettleForm
            // A new request starts from Stop for every row again.
            key={state.rows.map((row) => row.id).join(",")}
            threadTitle={state.threadTitle}
            rows={state.rows}
          />
        ) : null}
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function ServiceSettleForm(props: {
  readonly threadTitle: string | null;
  readonly rows: ReadonlyArray<ServiceSettleRow>;
}) {
  const gt = useGT();
  const [choices, setChoices] = useState<ReadonlyMap<string, ServiceSettleChoice>>(
    () => new Map(props.rows.map((row) => [row.id, row.keep ? "keep" : "stop"])),
  );
  const count = props.rows.length;
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>
          {props.threadTitle === null ? (
            <T>Settle this thread?</T>
          ) : (
            <T>
              Settle <Var>{props.threadTitle}</Var>?
            </T>
          )}
        </AlertDialogTitle>
        <AlertDialogDescription>
          {count === 1 ? (
            <T>A service it started is still running.</T>
          ) : (
            <T>
              <Var>{count}</Var> services it started are still running.
            </T>
          )}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ul className="m-0 flex list-none flex-col gap-2 px-6 py-0">
        {props.rows.map((row) => (
          <li key={row.id} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />
            <span className="min-w-0 truncate font-medium">{row.name}</span>
            {row.users > 0 ? (
              <span className="text-muted-foreground">
                <T>
                  <Var>{row.users}</Var> using
                </T>
              </span>
            ) : null}
            <span className="flex-1" />
            <ToggleGroup
              aria-label={gt`What happens to ${{ name: row.name }}`}
              variant="segmented"
              value={[choices.get(row.id) ?? "stop"]}
              onValueChange={(values) => {
                const choice = values[0];
                if (choice !== "stop" && choice !== "keep") return;
                setChoices((current) => new Map(current).set(row.id, choice));
              }}
            >
              <ToggleGroupItem value="stop">
                <T context="verb, stop a service">Stop</T>
              </ToggleGroupItem>
              <ToggleGroupItem value="keep">
                <T context="verb, keep a service running">Keep</T>
              </ToggleGroupItem>
            </ToggleGroup>
          </li>
        ))}
      </ul>
      <p className="m-0 px-6 pt-2 pb-5 text-xs text-muted-foreground">
        <T>Keep: it stops once nothing has used it for 30 minutes.</T>
      </p>
      <AlertDialogFooter>
        <AlertDialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </AlertDialogClose>
        <Button onClick={() => respondToServiceSettleDialog(choices)}>
          <T context="verb, settle a thread">Settle</T>
        </Button>
      </AlertDialogFooter>
    </>
  );
}
