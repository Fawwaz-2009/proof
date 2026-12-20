import { contractKey, contractQuery } from "../../../client/contract";

/** Every query in the agent-keys group: mutations invalidate this prefix. */
export const agentKeysQueryKey = contractKey("agentKeys");

/** `data` is `Result<{ agentKeys }, Unauthorized | ValidationError>`; rows decode back into `AgentKeyView`. */
export const agentKeysQueryOptions = () => contractQuery("agentKeys", "listAgentKeys");
