import { useEffect, useState } from "react";
import type { UpdateStatus } from "../../ipc.contract.ts";
import { useDesk } from "./desk-context.ts";

export function useUpdates(): UpdateStatus | undefined {
  const { bridge } = useDesk();
  const [status, setStatus] = useState<UpdateStatus>();
  useEffect(() => {
    const unsubscribe = bridge.onUpdateStatus(setStatus);
    bridge.getUpdateStatus().then(setStatus, () => undefined);
    return unsubscribe;
  }, [bridge]);
  return status;
}
