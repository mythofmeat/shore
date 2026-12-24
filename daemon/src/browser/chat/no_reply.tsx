import type { CredentialStatus } from "../../protocol/operations.ts";
import { conversation, errorText, streamReplies, workspace } from "../app/state.ts";
import { PLAN_WINDOWS } from "../budget_display.ts";
import { canUse, useProviderList } from "../settings/logins.tsx";
import { configAt } from "../settings_forms.ts";
import { useRowMenu } from "../sidebar/row_menu.ts";
import { PointMenu } from "../ui/controls.tsx";
import { Icon } from "../ui/icons.tsx";
import { toasts } from "../ui/toast.tsx";
import type { ChromeSnapshot } from "../workspace.ts";

function usedWords({ windows }: CredentialStatus): string {
  return windows.map((window) => `${window.window === "five_hour" || window.window === "seven_day" ? PLAN_WINDOWS[window.window].short : window.label} ${String(Math.round(window.percent_used * 100))}%`).join(" · ");
}

function answer(work: () => Promise<void>): void {
  void work().catch((error: unknown) => { toasts.show(errorText(error), "error"); });
}

function OtherLogins({ state }: { state: ChromeSnapshot }) {
  const { data } = useProviderList(state);
  const menu = useRowMenu();
  const model = configAt(state.config, "active_model");
  const provider = data?.providers.find((each) => typeof model === "string" && model.startsWith(`${each.name}:`));
  const others = provider?.credentials.filter((credential) => !credential.in_use && canUse(provider, credential)) ?? [];
  if (provider === undefined || others.length === 0) return null;
  const scope = { character: state.character, thread: state.thread };
  const answerWith = async (credential: string) => {
    const { provider: now, message } = await workspace.actions.run("select_credential", { provider: provider.name, credential });
    if (now.credentials.some((each) => each.name === credential && each.in_use)) await conversation.tryAgain(scope);
    else toasts.show(message);
  };
  const items = others.map((credential) => {
    const detail = usedWords(credential);
    return { label: credential.name, ...(detail === "" ? {} : { detail }), onSelect: () => answer(() => answerWith(credential.name)) };
  });
  return <>
    <button type="button" className="button" disabled={state.status !== "ready"} aria-haspopup="menu" aria-expanded={menu.at !== null} onClick={menu.openFrom}>Try again with…</button>
    {menu.at === null ? null : <PointMenu label="Try again with…" items={items} at={menu.at} close={menu.close} />}
  </>;
}

export function NoReply({ state, failure }: { state: ChromeSnapshot; failure: string | undefined }) {
  const scope = { character: state.character, thread: state.thread };
  const disabled = state.status !== "ready" || state.halt?.halted === true;
  if (failure === undefined) return <div className="no-reply"><button type="button" className="button" disabled={disabled} onClick={() => answer(() => conversation.regenerate({}, streamReplies()))}><Icon name="send" size={14} />Generate reply</button></div>;
  return <div className="notice-card" role="alert">
    <Icon name="alert" size={16} /><span>{failure}</span>
    <div className="notice-actions">
      <button type="button" className="button" disabled={disabled} onClick={() => answer(() => conversation.tryAgain(scope))}>Try again</button>
      <OtherLogins state={state} />
      <button type="button" className="button ghost" onClick={() => conversation.dismissFailure(scope)}>Dismiss</button>
    </div>
  </div>;
}
