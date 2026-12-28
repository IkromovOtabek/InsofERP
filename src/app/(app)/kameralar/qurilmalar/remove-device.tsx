"use client";

import { DeleteButton } from "@/components/delete-button";
import { removeDevice } from "../ulash/actions";

export const RemoveDevice = ({ agentId, id, name }: { agentId: string; id: string; name: string }) => <DeleteButton id={id} name={name} title="Qurilmani uzish" action={(rec) => removeDevice(agentId, rec)} />;
