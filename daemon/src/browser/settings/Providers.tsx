import { useEffect, useState, type ReactNode } from "react";
import type { CredentialStatus, ProviderPreset, ProviderStatus, SignInStarted } from "../../protocol/operations.ts";
import type { OperationInput } from "../../operations/types.ts";
import type { ChromeSnapshot } from "../workspace.ts";
import { Dialog, Menu, Spinner, Switch } from "../ui/controls.tsx";
import { toasts } from "../ui/toast.tsx";
import { errorText, workspace } from "../app/state.ts";
import { SettingsSection } from "./layout.tsx";
import { formatCost, formatNumber, formatTime, Loading, useAction, useOperation } from "./shared.tsx";

function ProviderModels({ state, provider }: { state: ChromeSnapshot; provider: string }) {
  const [hidden, setHidden] = useState(false);
  const listing = useOperation(state, "list_provider_models", { provider, include_hidden: hidden }, [provider, hidden]);
  const data = listing.data;
  return <div className="provider-models">
    <label className="check"><input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} />Include hidden models</label>
    {listing.error === "" ? null : <p className="form-error" role="alert">{listing.error}</p>}
    {data === undefined ? listing.error === "" ? <Spinner label="Loading models" /> : null : <div className="table-wrap">
      <table className="data-table">
        <thead><tr><th>Model</th><th>Source</th><th className="number">Context</th><th className="number">Max output</th><th>Supports</th></tr></thead>
        <tbody>
          {data.static.map((model) => <tr key={`s:${model.qualified_name}`}><td className="mono">{model.model_id}</td><td>Configured</td><td className="number">—</td><td className="number">{formatNumber(model.max_output_tokens)}</td><td>—</td></tr>)}
          {[...data.discovered, ...(hidden ? data.hidden : [])].map((model) => <tr key={`d:${model.model_id}`} className={data.hidden.includes(model) ? "muted-row" : ""}>
            <td><span className="mono">{model.model_id}</span>{model.display_name === null || model.display_name === model.model_id ? null : <div className="muted small">{model.display_name}</div>}</td>
            <td>{data.hidden.includes(model) ? "Hidden" : "Discovered"}</td>
            <td className="number">{formatNumber(model.context_length)}</td>
            <td className="number">{formatNumber(model.max_output_tokens)}</td>
            <td>{[model.supports_tools === true ? "tools" : "", model.supports_images === true ? "images" : "", model.supports_reasoning === true ? "reasoning" : "", model.supports_prompt_cache === true ? "caching" : ""].filter(Boolean).join(", ") || "—"}</td>
          </tr>)}
        </tbody>
      </table>
      {data.static.length + data.discovered.length === 0 ? <p className="settings-empty">No models listed. Fetch the model list to discover models from this provider.</p> : null}
    </div>}
    {data?.cache.fetched_at === undefined || data.cache.fetched_at === null ? null : <p className="settings-description">Last refreshed {formatTime(data.cache.fetched_at)}.</p>}
  </div>;
}

function FormDialog({ title, close, submit, action, danger = false, disabled = false, children }: {
  title: string; close: () => void; submit: () => Promise<string | undefined>; action: string; danger?: boolean; disabled?: boolean; children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Dialog title={title} close={close}>
    <form className="form" autoComplete="off" onSubmit={(event) => {
      event.preventDefault();
      setBusy(true); setError("");
      void submit().then((message) => { if (message !== undefined) toasts.show(message); close(); }).catch((failure: unknown) => setError(errorText(failure))).finally(() => setBusy(false));
    }}>
      {children}
      {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><button type="button" className="button" onClick={close}>Cancel</button><button type="submit" className={`button ${danger ? "danger" : "primary"}`} disabled={busy || disabled}>{busy ? "Working…" : action}</button></div>
    </form>
  </Dialog>;
}

type KeySource = "key" | "env" | "later";

function KeyFields({ source, setSource, secret, setSecret, env, setEnv, noCheck, setNoCheck, later, envHint }: {
  source: KeySource; setSource: (value: KeySource) => void; secret: string; setSecret: (value: string) => void; env: string; setEnv: (value: string) => void;
  noCheck: boolean; setNoCheck: (value: boolean) => void; later: boolean; envHint: string;
}) {
  return <>
    <fieldset className="field radio-group">
      <legend>API key source</legend>
      <label className="check"><input type="radio" name="key-source" checked={source === "key"} onChange={() => setSource("key")} />Enter API key (stored on daemon, not shown again)</label>
      <label className="check"><input type="radio" name="key-source" checked={source === "env"} onChange={() => setSource("env")} />Read from environment variable on daemon host</label>
      {later ? <label className="check"><input type="radio" name="key-source" checked={source === "later"} onChange={() => setSource("later")} />Configure later</label> : null}
    </fieldset>
    {source === "key" ? <label className="field"><span>API key</span><input className="input mono" type="password" autoComplete="new-password" spellCheck={false} data-autofocus value={secret} onChange={(event) => setSecret(event.target.value)} /></label> : null}
    {source === "env" ? <label className="field"><span>Environment variable</span><input className="input mono" spellCheck={false} placeholder={envHint} value={env} onChange={(event) => setEnv(event.target.value)} /></label> : null}
    {source === "later" ? null : <label className="check"><input type="checkbox" checked={noCheck} onChange={(event) => setNoCheck(event.target.checked)} />Skip credential verification</label>}
  </>;
}

function keyInput(provider: string, source: KeySource, secret: string, env: string, noCheck: boolean, name?: string): OperationInput<"add_credential"> | undefined {
  if (source === "later") return undefined;
  return {
    provider,
    ...(name === undefined || name.trim() === "" ? {} : { name: name.trim() }),
    ...(source === "key" ? { secret } : { env: env.trim() }),
    ...(noCheck ? { no_check: true } : {}),
  };
}

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  moonshotai: "Moonshot AI",
  zhipuai: "Zhipu AI",
  "zai-api": "Z.ai (API)",
  "zai-sub": "Z.ai (Subscription)",
  nanogpt: "NanoGPT",
  "opencode-go": "OpenCode Go",
  claude_agent: "Claude Subscription",
  agy: "Antigravity (agy)",
};

function providerLabel(name: string): string {
  return PROVIDER_LABELS[name] ?? name;
}

function AddProviderDialog({ presets, sdks, close, done }: { presets: readonly ProviderPreset[]; sdks: readonly string[]; close: () => void; done: () => void }) {
  const [choice, setChoice] = useState(presets.find((preset) => !preset.configured)?.name ?? "custom");
  const [name, setName] = useState("");
  const [sdk, setSdk] = useState("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [noAuth, setNoAuth] = useState(false);
  const [discover, setDiscover] = useState(true);
  const [source, setSource] = useState<KeySource>("key");
  const [secret, setSecret] = useState("");
  const [env, setEnv] = useState("");
  const [noCheck, setNoCheck] = useState(false);
  const [addedProvider, setAddedProvider] = useState<string | null>(null);
  const preset = presets.find((item) => item.name === choice);
  const custom = preset === undefined;
  const login = preset?.credential_kind === "login";
  const ownSignIn = preset?.credential_kind === "none";
  const wantsKey = !login && !ownSignIn && !(custom && noAuth);
  const provider = custom ? name.trim() : choice;
  const needsBaseUrl = custom && sdk === "openai" && baseUrl.trim() === "";
  const ready = provider !== "" && !needsBaseUrl && (!wantsKey || source === "later" || (source === "key" ? secret.trim() !== "" : env.trim() !== ""));
  return <FormDialog title="Add provider" close={close} action={addedProvider === provider ? "Save API key" : "Add"} disabled={!ready} submit={async () => {
    if (addedProvider !== provider) {
      await workspace.actions.run("add_provider", {
        name: provider,
        ...(custom ? { sdk, ...(baseUrl.trim() === "" ? {} : { base_url: baseUrl.trim() }), ...(noAuth ? { no_auth: true } : {}) } : {}),
        ...(discover ? {} : { discover: false }),
      });
      setAddedProvider(provider);
      done();
    }
    const key = wantsKey ? keyInput(provider, source, secret, env, noCheck) : undefined;
    if (key === undefined) return `Added ${provider}`;
    try {
      const added = await workspace.actions.run("add_credential", key);
      done();
      return added.message;
    } catch (failure) {
      throw new Error(`Added ${provider}, but failed to save API key: ${errorText(failure)}`);
    }
  }}>
    <label className="field"><span>Provider</span><select className="select" value={choice} disabled={addedProvider !== null} onChange={(event) => setChoice(event.target.value)}>
      {presets.map((item) => <option key={item.name} value={item.name} disabled={item.configured}>{providerLabel(item.name)}{item.configured ? " (added)" : ""}</option>)}
      <option value="custom">Custom provider or local server…</option>
    </select></label>
    {preset === undefined ? <>
      <label className="field"><span>Name</span><input className="input mono" spellCheck={false} placeholder="local" disabled={addedProvider !== null} value={name} onChange={(event) => setName(event.target.value.toLowerCase())} /></label>
      <label className="field"><span>SDK</span><select className="select" disabled={addedProvider !== null} value={sdk} onChange={(event) => setSdk(event.target.value)}>{sdks.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
      <label className="field"><span>Base URL</span><input className="input mono" spellCheck={false} placeholder="http://localhost:11434/v1" disabled={addedProvider !== null} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} /></label>
      {needsBaseUrl ? <p className="form-hint">Enter the OpenAI-compatible base URL for this custom server.</p> : null}
      <label className="check"><input type="checkbox" disabled={addedProvider !== null} checked={noAuth} onChange={(event) => setNoAuth(event.target.checked)} />No API key required</label>
    </> : <p className="form-text">{preset.sdk}{preset.base_url === null ? "" : ` · ${preset.base_url}`}</p>}
    <label className="check"><input type="checkbox" disabled={addedProvider !== null} checked={discover} onChange={(event) => setDiscover(event.target.checked)} />Discover models automatically</label>
    {login ? <p className="form-text">This provider uses Claude OAuth logins instead of API keys. Sign in from the provider card after adding it.</p> : null}
    {ownSignIn ? <p className="form-text">This provider uses {preset.sdk} with its own Google sign-in. Sign in from the provider card after adding it.</p> : null}
    {wantsKey ? <KeyFields source={source} setSource={setSource} secret={secret} setSecret={setSecret} env={env} setEnv={setEnv} noCheck={noCheck} setNoCheck={setNoCheck} later envHint={preset?.api_key_env ?? "LLM_API_KEY"} /> : null}
  </FormDialog>;
}

function KeyDialog({ provider, replace, close, done }: { provider: ProviderStatus; replace?: CredentialStatus; close: () => void; done: () => void }) {
  const [name, setName] = useState("");
  const [source, setSource] = useState<KeySource>("key");
  const [secret, setSecret] = useState("");
  const [env, setEnv] = useState("");
  const [noCheck, setNoCheck] = useState(false);
  const ready = source === "key" ? secret.trim() !== "" : env.trim() !== "";
  return <FormDialog title={replace === undefined ? `Add API key to ${provider.name}` : `Replace ${provider.name} key ${replace.name}`} close={close} action={replace === undefined ? "Add key" : "Replace"} disabled={!ready} submit={async () => {
    const result = replace === undefined
      ? await workspace.actions.run("add_credential", keyInput(provider.name, source, secret, env, noCheck, name) ?? { provider: provider.name })
      : await workspace.actions.run("update_credential", { provider: provider.name, credential: replace.name, secret, ...(noCheck ? { no_check: true } : {}) });
    done();
    return result.message;
  }}>
    {replace === undefined ? <label className="field"><span>Name <span className="muted">(optional)</span></span><input className="input mono" spellCheck={false} placeholder={provider.credentials.length === 0 ? "default" : "work"} value={name} onChange={(event) => setName(event.target.value)} /></label> : null}
    {replace === undefined
      ? <KeyFields source={source} setSource={setSource} secret={secret} setSecret={setSecret} env={env} setEnv={setEnv} noCheck={noCheck} setNoCheck={setNoCheck} later={false} envHint="OPENROUTER_WORK_KEY" />
      : <>
        <label className="field"><span>New API key</span><input className="input mono" type="password" autoComplete="new-password" spellCheck={false} data-autofocus value={secret} onChange={(event) => setSecret(event.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={noCheck} onChange={(event) => setNoCheck(event.target.checked)} />Skip credential verification</label>
      </>}
  </FormDialog>;
}

function LimitDialog({ provider, credential, close, done }: { provider: string; credential: CredentialStatus; close: () => void; done: () => void }) {
  const [amount, setAmount] = useState(credential.limit === null ? "" : String(credential.limit.cost_usd));
  const [period, setPeriod] = useState<"hour" | "day" | "week" | "month">(credential.limit?.period ?? "month");
  const [clearing, setClearing] = useState(false);
  const cost = Number(amount);
  return <FormDialog title={`Spending limit for ${credential.name}`} close={close} action={clearing ? "Remove limit" : "Save limit"} danger={clearing} disabled={!clearing && !(Number.isFinite(cost) && cost > 0)} submit={async () => {
    const result = await workspace.actions.run("set_credential_limit", clearing ? { provider, credential: credential.name, cost_usd: null } : { provider, credential: credential.name, cost_usd: cost, period });
    done();
    return result.message;
  }}>
    <p className="form-text">When the limit is reached, requests fall back to the next key for {provider}, or fail if none are available.</p>
    <div className="inline-form">
      <label className="field"><span>Maximum (USD)</span><input className="input" inputMode="decimal" data-autofocus value={amount} disabled={clearing} onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))} /></label>
      <label className="field"><span>Period</span><select className="select" value={period} disabled={clearing} onChange={(event) => setPeriod(event.target.value as typeof period)}>
        <option value="hour">hour</option><option value="day">day</option><option value="week">week</option><option value="month">month</option>
      </select></label>
    </div>
    {credential.limit === null ? null : <label className="check"><input type="checkbox" checked={clearing} onChange={(event) => setClearing(event.target.checked)} />Remove spending limit</label>}
  </FormDialog>;
}

const CLAUDE_SIGN_IN = {
  intro: "Opens Claude’s sign-in page in a new tab. Sign in to the desired account, then paste the returned code below. Use a private window if your browser automatically signs into another account.",
  page: "Claude’s",
  after: "Paste the code shown after signing in below.",
};
const OWN_SIGN_IN_WORDS = {
  intro: "Opens Google’s sign-in page in a new tab. Sign in to the account agy should use, then paste the returned code or redirect URL below.",
  page: "Google’s",
  after: "Paste the code or redirect URL shown after signing in below.",
};

function SignInDialog({ provider: { name: provider, sdk }, credential, close, done }: { provider: ProviderStatus; credential?: CredentialStatus; close: () => void; done: () => void }) {
  const own = sdk === OWN_SIGN_IN;
  const unnamed = credential?.kind === "none";
  const [name, setName] = useState("");
  const [started, setStarted] = useState<SignInStarted>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const start = async () => {
    setBusy(true); setError("");
    try {
      const flow = await workspace.actions.run("start_sign_in", unnamed ? { provider } : credential === undefined
        ? { provider, add: true, ...(name.trim() === "" ? {} : { credential: name.trim() }) }
        : { provider, credential: credential.name });
      setStarted(flow);
      window.open(flow.url, "_blank", "noopener,noreferrer");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const stop = () => {
    if (started !== undefined) void workspace.actions.run("cancel_sign_in", { provider, credential: started.credential }).catch(() => undefined);
    close();
  };
  const finish = async (flow: SignInStarted) => {
    setBusy(true); setError("");
    try {
      const result = await workspace.actions.run("finish_sign_in", { provider, credential: flow.credential, code: code.trim() });
      done();
      toasts.show(result.message);
      close();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const again = async (flow: SignInStarted) => {
    await workspace.actions.run("cancel_sign_in", { provider, credential: flow.credential }).catch(() => undefined);
    setStarted(undefined);
    setCode("");
    await start();
  };
  const words = own ? OWN_SIGN_IN_WORDS : CLAUDE_SIGN_IN;
  const title = unnamed ? `Sign ${provider} in to Google` : credential === undefined ? `Add ${own ? "Google" : "Claude"} login` : `Sign ${credential.name} in again`;
  if (started === undefined) {
    return <Dialog title={title} close={stop}>
      <form className="form" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void start(); }}>
        {credential === undefined ? <label className="field"><span>Name <span className="muted">(optional; defaults to account email)</span></span><input className="input mono" spellCheck={false} placeholder="work" data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label> : null}
        <p className="form-text">{words.intro}</p>
        {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions"><button type="button" className="button" onClick={close}>Cancel</button><button type="submit" className="button primary" disabled={busy}>{busy ? "Working…" : "Open sign-in page"}</button></div>
      </form>
    </Dialog>;
  }
  return <Dialog title={title} close={stop}>
    <form className="form" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void finish(started); }}>
      <p className="form-text">{words.page} sign-in page opened in a new tab. If it did not open, <a href={started.url} target="_blank" rel="noopener noreferrer">open it manually</a>. {words.after}</p>
      <label className="field"><span>Code</span><input className="input mono" spellCheck={false} autoComplete="off" data-autofocus value={code} onChange={(event) => setCode(event.target.value)} /></label>
      <p className="form-text">Code expires at {formatTime(started.expires_at)}.</p>
      {error === "" ? null : <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="button" onClick={stop}>Cancel</button>
        {error === "" ? null : <button type="button" className="button" disabled={busy} onClick={() => void again(started)}>Start over</button>}
        <button type="submit" className="button primary" disabled={busy || code.trim() === ""}>{busy ? "Working…" : "Finish"}</button>
      </div>
    </form>
  </Dialog>;
}

function LoginLimitDialog({ provider, credential, close, done }: { provider: string; credential: CredentialStatus; close: () => void; done: () => void }) {
  const own = (label: string): string => {
    const window = credential.windows.find((item) => item.label === label);
    return window?.limit_set === true ? String(Math.round(window.limit * 100)) : "";
  };
  const [session, setSession] = useState(own("session"));
  const [weekly, setWeekly] = useState(own("weekly"));
  const valid = (text: string): boolean => text === "" || (Number(text) > 0 && Number(text) <= 100);
  const limit = (text: string): number | null => (text === "" ? null : Number(text) / 100);
  return <FormDialog title={`Limits for ${credential.name}`} close={close} action="Save limits" disabled={!valid(session) || !valid(weekly)} submit={async () => {
    const result = await workspace.actions.run("set_credential_limit", { provider, credential: credential.name, windows: [{ window: "session", limit: limit(session) }, { window: "weekly", limit: limit(weekly) }] });
    done();
    return result.message;
  }}>
    <p className="form-text">When a limit is reached, requests move to another login with available capacity, or fail if none is available (in-flight replies finish first). If left empty, Shore switches near the end of the window when another login has capacity, or continues until Claude rate-limits it.</p>
    <div className="inline-form">
      <label className="field"><span>5-hour session (%)</span><input className="input" inputMode="decimal" placeholder="95" data-autofocus value={session} onChange={(event) => setSession(event.target.value.replace(/[^\d.]/g, ""))} /></label>
      <label className="field"><span>Week (%)</span><input className="input" inputMode="decimal" placeholder="98" value={weekly} onChange={(event) => setWeekly(event.target.value.replace(/[^\d.]/g, ""))} /></label>
    </div>
  </FormDialog>;
}

function RenameDialog({ provider: { name: provider, sdk }, credential, close, done }: { provider: ProviderStatus; credential: CredentialStatus; close: () => void; done: () => void }) {
  const [name, setName] = useState(credential.name);
  return <FormDialog title={`Rename ${credential.name}`} close={close} action="Rename" disabled={name.trim() === "" || name.trim() === credential.name} submit={async () => {
    const result = await workspace.actions.run("update_credential", { provider, credential: credential.name, rename: name.trim() });
    done();
    return result.message;
  }}>
    <label className="field"><span>New name</span><input className="input mono" spellCheck={false} data-autofocus value={name} onChange={(event) => setName(event.target.value)} /></label>
    {sdk === OWN_SIGN_IN ? null : <p className="form-text">Previously recorded usage remains under the old name.</p>}
  </FormDialog>;
}

function ConfirmDialog({ title, text, action, close, run }: { title: string; text: string; action: string; close: () => void; run: () => Promise<string | undefined> }) {
  return <FormDialog title={title} close={close} action={action} danger submit={run}><p className="form-text">{text}</p></FormDialog>;
}

const STANDING: Record<CredentialStatus["standing"], { label: string; tone: string }> = {
  works: { label: "Valid", tone: "ok" },
  invalid: { label: "Rejected", tone: "warn" },
  over_quota: { label: "Over quota", tone: "warn" },
  signed_out: { label: "Signed out", tone: "warn" },
  missing: { label: "Missing", tone: "warn" },
  not_checked: { label: "Unchecked", tone: "off" },
};

const OWN_SIGN_IN = "agy";

const ownLogins = (provider: ProviderStatus) => provider.sdk === OWN_SIGN_IN && provider.credentials.every((credential) => credential.kind === "login");
const isNext = (credential: CredentialStatus) => credential.next === true;
const isSettling = (credential: CredentialStatus) => credential.checking === true || isNext(credential);

function canUse(provider: ProviderStatus, credential: CredentialStatus): boolean {
  if (!ownLogins(provider) || credential.standing === "signed_out") return false;
  return credential.in_use ? provider.credentials.some(isNext) : !isNext(credential);
}

function credentialSource(credential: CredentialStatus, sdk: string): string {
  if (sdk === OWN_SIGN_IN) return [`${sdk} Google sign-in`, credential.hint === credential.name ? null : credential.hint].filter((part) => part !== null).join(" · ");
  if (credential.kind === "env") return `$${credential.env ?? ""}${credential.hint === null ? "" : ` ${credential.hint}`}`;
  if (credential.kind === "login") return ["Claude login", credential.hint === credential.name ? null : credential.hint, credential.plan].filter((part) => part !== null && part !== undefined).join(" · ");
  return `Stored on daemon ${credential.hint ?? ""}`.trim();
}

function windowLine(window: CredentialStatus["windows"][number]): string {
  const name = window.label === "session" ? "Session" : window.label === "weekly" ? "Week" : window.label;
  return [
    `${name} ${String(Math.round(window.percent_used * 100))}%`,
    window.limit_set ? `limit ${String(Math.round(window.limit * 100))}%${window.at_limit ? ", reached" : ""}` : "",
    window.resets_at === null ? "" : `resets ${formatTime(window.resets_at)}`,
  ].filter(Boolean).join(", ");
}

type CredentialDialog = { kind: "add" | "sign-in" } | { kind: "replace" | "limit" | "login-limit" | "rename" | "remove" | "sign-in-again"; credential: CredentialStatus } | { kind: "remove-provider" };

function CredentialRow({ provider, credential, index, count, open, refreshed }: {
  provider: ProviderStatus; credential: CredentialStatus; index: number; count: number; open: (dialog: CredentialDialog) => void; refreshed: () => void;
}) {
  const { busy, run } = useAction();
  const own = provider.sdk === OWN_SIGN_IN;
  const login = credential.kind === "login" && !own;
  const limited = login || own;
  const check = () => act(() => workspace.actions.run("test_credential", { provider: provider.name, credential: credential.name }).then((result) => ({ message: `${credential.name}: ${result.detail}` })));
  const standing = limited && credential.standing === "over_quota" ? { label: "At limit", tone: "warn" }
    : credential.standing === "not_checked" && credential.checking === true ? { label: "Checking…", tone: "off" } : STANDING[credential.standing];
  const keys = provider.credentials.filter((item) => item.kind === "api_key" || item.kind === "env").map((item) => item.name);
  const act = (work: () => Promise<{ message: string }>) => void run(async () => { const result = await work(); refreshed(); return result.message; });
  const move = (step: number) => {
    const order = keys.filter((name) => name !== credential.name);
    order.splice(index + step, 0, credential.name);
    act(() => workspace.actions.run("order_credentials", { provider: provider.name, order }));
  };
  const editable = credential.kind === "api_key" || credential.kind === "env";
  return <li className={`credential ${credential.enabled ? "" : "disabled"}`}>
    <div className="credential-main">
      <div className="credential-title">
        <span className="mono">{credential.name}</span>
        {credential.in_use ? <span className="tag">In use</span> : null}
        {isNext(credential) ? <span className="tag">Next</span> : null}
        {credential.pinned ? <span className="tag">Pinned</span> : null}
        {credential.enabled ? null : <span className="tag muted-tag">Disabled</span>}
      </div>
      <span className="setting-description">{credential.standing === "missing" && credential.detail !== null ? credential.detail : credentialSource(credential, provider.sdk)}</span>
      {credential.detail === null || credential.standing === "works" || credential.standing === "missing" || (limited && credential.standing === "over_quota") || credential.detail.toLowerCase() === standing.label.toLowerCase() ? null : <span className="setting-description">{credential.detail}</span>}
      {credential.windows.map((window) => <span key={window.window} className="setting-description">{windowLine(window)}</span>)}
      <span className="setting-description">
        {[
          credential.usage === null ? "" : `${formatCost(credential.usage.cost_usd)} in last 30 days (${formatNumber(credential.usage.calls)} ${credential.usage.calls === 1 ? "call" : "calls"})`,
          credential.limit === null ? "" : `Limit ${formatCost(credential.limit.cost_usd)}/${credential.limit.period}: ${formatCost(credential.limit.spent_usd)} spent${credential.limit.at_limit ? " (reached)" : ""}`,
          credential.checked_at === null ? "" : `Checked ${formatTime(credential.checked_at)}`,
        ].filter(Boolean).join(" · ")}
      </span>
    </div>
    <div className="actions-row tight">
      <span className={`status-pill ${standing.tone}`}>{standing.label}</span>
      {editable ? <>
        <button type="button" className="button ghost" disabled={busy} onClick={() => act(() => workspace.actions.run("test_credential", { provider: provider.name, credential: credential.name }).then((result) => ({ message: `${credential.name}: ${result.detail}` })))}>{busy ? "Working…" : "Test"}</button>
        <Menu label={`Actions for ${credential.name}`} items={[
          credential.pinned
            ? { label: "Automatic selection", description: "First working key in order", onSelect: () => act(() => workspace.actions.run("select_credential", { provider: provider.name, credential: null })) }
            : { label: "Pin this key", disabled: !credential.enabled, onSelect: () => act(() => workspace.actions.run("select_credential", { provider: provider.name, credential: credential.name })) },
          { label: "Move up", disabled: index === 0, onSelect: () => move(-1) },
          { label: "Move down", disabled: index >= count - 1, onSelect: () => move(1) },
          "separator",
          credential.enabled
            ? { label: "Disable", onSelect: () => act(() => workspace.actions.run("update_credential", { provider: provider.name, credential: credential.name, enabled: false })) }
            : { label: "Enable", onSelect: () => act(() => workspace.actions.run("update_credential", { provider: provider.name, credential: credential.name, enabled: true })) },
          { label: credential.limit === null ? "Set spending limit…" : "Edit spending limit…", onSelect: () => open({ kind: "limit", credential }) },
          { label: "Rename…", onSelect: () => open({ kind: "rename", credential }) },
          ...(credential.kind === "api_key" ? [{ label: "Replace key…", onSelect: () => open({ kind: "replace", credential }) }] : []),
          "separator",
          { label: "Remove…", danger: true, onSelect: () => open({ kind: "remove", credential }) },
        ]} />
      </> : null}
      {own ? <>
        <button type="button" className="button ghost" disabled={busy} onClick={check}>{busy ? "Working…" : "Check"}</button>
        {canUse(provider, credential) ? <button type="button" className="button" disabled={busy} aria-label={`${credential.in_use ? "Keep using" : "Use"} ${credential.name}`}
          onClick={() => act(() => workspace.actions.run("select_credential", { provider: provider.name, credential: credential.name }))}>{credential.in_use ? "Keep" : "Use"}</button> : null}
        {credential.kind === "none" || credential.standing === "signed_out" ? <button type="button" className="button" onClick={() => open({ kind: "sign-in-again", credential })}>{credential.standing === "signed_out" ? "Sign in" : "Sign in again"}</button> : null}
        {credential.kind === "none" ? null : <Menu label={`Actions for ${credential.name}`} items={[
          ...(credential.standing === "signed_out" ? [] : [{ label: "Sign in again…", onSelect: () => open({ kind: "sign-in-again", credential }) }]),
          { label: "Rename…", onSelect: () => open({ kind: "rename", credential }) },
          "separator",
          { label: "Remove…", danger: true, onSelect: () => open({ kind: "remove", credential }) },
        ]} />}
      </> : null}
      {login ? <>
        {credential.standing === "signed_out"
          ? <button type="button" className="button" onClick={() => open({ kind: "sign-in-again", credential })}>Sign in</button>
          : <button type="button" className="button ghost" disabled={busy} onClick={check}>{busy ? "Working…" : "Check"}</button>}
        <Menu label={`Actions for ${credential.name}`} items={[
          credential.pinned
            ? { label: "Automatic selection", description: "Login with capacity whose weekly window resets soonest", onSelect: () => act(() => workspace.actions.run("select_credential", { provider: provider.name, credential: null })) }
            : { label: "Pin this login", disabled: !credential.enabled || credential.standing === "signed_out", onSelect: () => act(() => workspace.actions.run("select_credential", { provider: provider.name, credential: credential.name })) },
          { label: "Set limits…", onSelect: () => open({ kind: "login-limit", credential }) },
          { label: "Sign in again…", onSelect: () => open({ kind: "sign-in-again", credential }) },
          ...(credential.name === "subscription" ? [] : [{ label: "Rename…", onSelect: () => open({ kind: "rename", credential }) }]),
          "separator",
          credential.enabled
            ? { label: "Disable", onSelect: () => act(() => workspace.actions.run("update_credential", { provider: provider.name, credential: credential.name, enabled: false })) }
            : { label: "Enable", onSelect: () => act(() => workspace.actions.run("update_credential", { provider: provider.name, credential: credential.name, enabled: true })) },
          ...(credential.name === "subscription" ? [] : ["separator" as const, { label: "Remove…", danger: true, onSelect: () => open({ kind: "remove", credential }) }]),
        ]} />
      </> : null}
    </div>
  </li>;
}

function TransportForm({ provider, sdks, close, done }: { provider: ProviderStatus; sdks: readonly string[]; close: () => void; done: () => void }) {
  const [sdk, setSdk] = useState(provider.sdk);
  const [baseUrl, setBaseUrl] = useState(provider.base_url ?? "");
  const [discover, setDiscover] = useState(provider.discovery_enabled);
  const [ignore, setIgnore] = useState(provider.ignore_models.join("\n"));
  const [subscription, setSubscription] = useState(provider.subscription);
  const patterns = ignore.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return <FormDialog title={`${provider.name} settings`} close={close} action="Save" submit={async () => {
    const changes: OperationInput<"update_provider"> = { provider: provider.name };
    if (sdk !== provider.sdk) changes.sdk = sdk;
    if (baseUrl.trim() !== (provider.base_url ?? "")) changes.base_url = baseUrl.trim() === "" ? null : baseUrl.trim();
    if (discover !== provider.discovery_enabled) changes.discover = discover;
    if (patterns.join("\n") !== provider.ignore_models.join("\n")) changes.ignore_models = patterns;
    if (subscription !== provider.subscription) changes.subscription = subscription;
    if (Object.keys(changes).length === 1) return undefined;
    const result = await workspace.actions.run("update_provider", changes);
    done();
    return result.message;
  }}>
    <label className="field"><span>SDK</span><select className="select" value={sdk} onChange={(event) => setSdk(event.target.value)}>{sdks.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
    <label className="field"><span>Base URL <span className="muted">(leave empty for default)</span></span><input className="input mono" spellCheck={false} value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} /></label>
    <div className="field-row"><span className="field-label">Discover models</span><div className="field-input"><Switch checked={discover} change={setDiscover} label="Discover models" /></div></div>
    <label className="field"><span>Ignored models <span className="muted">(one glob pattern per line; prefix with ! to un-ignore)</span></span><textarea className="input textarea mono" rows={3} value={ignore} onChange={(event) => setIgnore(event.target.value)} /></label>
    <div className="field-row"><span className="field-label">Subscription billing</span><div className="field-input"><Switch checked={subscription} change={setSubscription} label="Subscription billing" /></div></div>
  </FormDialog>;
}

function providerStanding(provider: ProviderStatus): { label: string; tone: string; ready: boolean } {
  const own = provider.sdk === OWN_SIGN_IN;
  if (provider.no_auth && !own) return { label: "Ready", tone: "ok", ready: true };
  const logins = provider.credential_kind === "login" || own;
  const used = own ? provider.credentials.filter((credential) => credential.in_use) : [];
  const standings = (used.length === 0 ? provider.credentials : used).filter((credential) => credential.enabled).map((credential) => credential.standing);
  if (standings.includes("works")) return { label: "Ready", tone: "ok", ready: true };
  if (standings.includes("not_checked")) return { label: "Unchecked", tone: "off", ready: true };
  if (standings.includes("over_quota")) return { label: logins ? "At limit" : "Over quota", tone: "warn", ready: false };
  if (provider.credentials.length === 0) return { label: logins ? "Not signed in" : "No API key", tone: "warn", ready: false };
  if (standings.length === 0) return { label: logins ? "All logins disabled" : "All keys disabled", tone: "warn", ready: false };
  return { label: logins ? "Not signed in" : "No valid key", tone: "warn", ready: false };
}

function modelsLine(provider: ProviderStatus): string {
  if (!provider.discovery_enabled) return "Static configuration only";
  if (!provider.cache.present) return "Discovery enabled (not yet fetched)";
  return `${String(provider.cache.visible)} discovered${provider.cache.hidden === 0 ? "" : `, ${String(provider.cache.hidden)} ignored`}, fetched ${formatTime(provider.cache.fetched_at)}`;
}

function selectionLine(provider: ProviderStatus): string {
  if (provider.sdk === OWN_SIGN_IN) {
    const next = provider.credentials.find(isNext);
    return next === undefined ? "Manual (stays on the chosen login)" : `Switches to ${next.name} when replies in progress have finished`;
  }
  if (provider.pinned !== null) return `Pinned to ${provider.pinned}`;
  return provider.selection === "room" ? "Automatic (login with capacity, soonest weekly reset)" : "Automatic (first working key in order)";
}

function removalText(provider: ProviderStatus, credential: CredentialStatus): string {
  if (provider.sdk === OWN_SIGN_IN) return `Removes this login from ${provider.name} and deletes its saved sign-in. The Google account is not affected, and threads keep their conversations.`;
  if (credential.kind === "login") return `Removes this login from ${provider.name}. The saved session is deleted and its directory is moved aside.`;
  return credential.kind === "api_key" ? `Removes this API key from ${provider.name} and deletes the stored secret.` : `Stops ${provider.name} from reading $${credential.env ?? ""}; the environment variable itself is not modified.`;
}

function ProviderCard({ state, provider, sdks, refreshed }: { state: ChromeSnapshot; provider: ProviderStatus; sdks: readonly string[]; refreshed: () => void }) {
  const [models, setModels] = useState(false);
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<CredentialDialog>();
  const { busy, run } = useAction();
  const off = !provider.enabled;
  const standing = providerStanding(provider);
  const own = provider.sdk === OWN_SIGN_IN;
  const logins = provider.credential_kind === "login" || ownLogins(provider);
  const close = () => setDialog(undefined);
  const keyCount = provider.credentials.filter((credential) => credential.kind === "api_key" || credential.kind === "env").length;
  const turn = (enabled: boolean) => void run(async () => { const result = await workspace.actions.run("update_provider", { provider: provider.name, enabled }); refreshed(); return result.message; });
  return <div className={`provider ${off ? "disabled" : ""}`}>
    <div className="provider-head">
      <div className="provider-title">
        <span className="setting-label">{provider.name}</span>
        <span className="setting-description">{provider.sdk}{provider.base_url === null ? "" : ` · ${provider.base_url}`}</span>
      </div>
      <div className="actions-row tight">
        {off ? <button type="button" className="button" disabled={busy} onClick={() => turn(true)}>Enable</button> : <span className={`status-pill ${standing.tone}`}>{standing.label}</span>}
        <Menu label={`Actions for ${provider.name}`} items={[
          { label: "Settings…", onSelect: () => setEditing(true) },
          ...(off ? [] : [{ label: "Disable", onSelect: () => turn(false) }]),
          "separator",
          { label: "Remove…", danger: true, onSelect: () => setDialog({ kind: "remove-provider" }) },
        ]} />
      </div>
    </div>
    {off ? null : <>
      <dl className="kv">
        {provider.no_auth && !own ? <div className="kv-row"><dt>Auth</dt><dd>None</dd></div> : provider.credentials.length < 2 ? null : <div className="kv-row"><dt>Selection</dt><dd>{selectionLine(provider)}</dd></div>}
        {provider.selection_detail === undefined ? null : <div className="kv-row"><dt>Active</dt><dd>{provider.selection_detail}</dd></div>}
        <div className="kv-row"><dt>Models</dt><dd>{modelsLine(provider)}</dd></div>
        {provider.ignore_models.length === 0 ? null : <div className="kv-row"><dt>Ignored models</dt><dd className="mono">{provider.ignore_models.join(", ")}</dd></div>}
      </dl>
      {provider.no_auth && !own ? null : <ul className="credential-list" aria-label={`${provider.name} ${logins ? "logins" : own ? "sign-in" : "keys"}`}>
        {provider.credentials.map((credential, index) => <CredentialRow key={credential.name} provider={provider} credential={credential} index={index} count={keyCount} open={setDialog} refreshed={refreshed} />)}
      </ul>}
      <div className="actions-row">
        {logins ? <button type="button" className="button" onClick={() => setDialog({ kind: "sign-in" })}>Add login</button> : null}
        {logins || provider.no_auth ? null : <button type="button" className="button" onClick={() => setDialog({ kind: "add" })}>Add key</button>}
        <button type="button" className="button ghost" aria-expanded={models} onClick={() => setModels(!models)}>{models ? "Hide models" : "Show models"}</button>
        {provider.discovery_enabled ? <button type="button" className="button ghost" disabled={busy} onClick={() => void run(async () => {
          const result = await workspace.actions.run("refresh_provider_models", { provider: provider.name }); refreshed(); return `Found ${String(result.model_count)} models on ${provider.name}`;
        })}>{busy ? "Fetching…" : "Fetch model list"}</button> : null}
      </div>
    </>}
    {models ? <ProviderModels state={state} provider={provider.name} /> : null}
    {editing ? <TransportForm provider={provider} sdks={sdks} close={() => setEditing(false)} done={refreshed} /> : null}
    {dialog?.kind === "add" ? <KeyDialog provider={provider} close={close} done={refreshed} /> : null}
    {dialog?.kind === "replace" ? <KeyDialog provider={provider} replace={dialog.credential} close={close} done={refreshed} /> : null}
    {dialog?.kind === "limit" ? <LimitDialog provider={provider.name} credential={dialog.credential} close={close} done={refreshed} /> : null}
    {dialog?.kind === "login-limit" ? <LoginLimitDialog provider={provider.name} credential={dialog.credential} close={close} done={refreshed} /> : null}
    {dialog?.kind === "sign-in" ? <SignInDialog provider={provider} close={close} done={refreshed} /> : null}
    {dialog?.kind === "sign-in-again" ? <SignInDialog provider={provider} credential={dialog.credential} close={close} done={refreshed} /> : null}
    {dialog?.kind === "rename" ? <RenameDialog provider={provider} credential={dialog.credential} close={close} done={refreshed} /> : null}
    {dialog?.kind === "remove" ? <ConfirmDialog title={`Remove ${dialog.credential.name}?`} action={dialog.credential.kind === "login" ? "Remove login" : "Remove key"} close={close}
      text={removalText(provider, dialog.credential)}
      run={async () => { const result = await workspace.actions.run("remove_credential", { provider: provider.name, credential: dialog.credential.name }); refreshed(); return result.message; }} /> : null}
    {dialog?.kind === "remove-provider" ? <ConfirmDialog title={`Remove ${provider.name}?`} action="Remove provider" close={close}
      text={`Removes ${provider.name}, its credentials, and its limits from the configuration. Rejected if any character, thread, or wake still references one of its models.`}
      run={async () => { const result = await workspace.actions.run("remove_provider", { provider: provider.name }); refreshed(); return `Removed ${result.provider}`; }} /> : null}
  </div>;
}

const SOON_MS = 2000;

export function ProvidersPage({ state }: { state: ChromeSnapshot }) {
  const providers = useOperation(state, "list_providers", {}, []);
  const presets = useOperation(state, "provider_presets", {}, [providers.data]);
  const [adding, setAdding] = useState(false);
  const { busy, run } = useAction();
  useEffect(() => {
    if (providers.data?.providers.some((provider) => provider.credentials.some(isSettling)) !== true) return undefined;
    const soon = setTimeout(providers.refresh, SOON_MS);
    return () => clearTimeout(soon);
  }, [providers.data, providers.refresh]);
  const sdks = presets.data?.sdks ?? [];
  const all = providers.data?.providers ?? [];
  const groups: [string, string | undefined, ProviderStatus[]][] = [
    ["Needs attention", "Providers unable to handle requests.", all.filter((provider) => provider.enabled && !providerStanding(provider).ready)],
    ["Ready", undefined, all.filter((provider) => provider.enabled && providerStanding(provider).ready)],
    ["Disabled", "Disabled providers are not used for model calls.", all.filter((provider) => !provider.enabled)],
  ];
  return <>
    <p className="settings-description">Model providers configured on the daemon along with their API keys or logins. Providers needing attention appear first.</p>
    <div className="actions-row">
      <button type="button" className="button primary" disabled={presets.data === undefined} onClick={() => setAdding(true)}>Add provider</button>
      {all.some((provider) => provider.enabled && provider.discovery_enabled) ? <button type="button" className="button" disabled={busy} onClick={() => void run(async () => {
        const result = await workspace.actions.run("refresh_all_provider_models", {});
        providers.refresh();
        const failed = result.results.flatMap((item) => item.ok ? [] : [`${item.provider} (${item.error})`]);
        if (failed.length > 0) throw new Error(`Failed to fetch model lists from ${failed.join(", ")}`);
        return `Fetched model lists from ${result.results.map((item) => item.provider).join(", ")}`;
      })}>{busy ? "Fetching…" : "Fetch all model lists"}</button> : null}
    </div>
    <Loading error={providers.error} ready={providers.data !== undefined}>
      {all.length === 0 ? <p className="settings-empty">No providers configured. Add a provider to make its models available.</p> : null}
      {groups.map(([title, description, members]) => members.length === 0 ? null : <SettingsSection key={title} title={title} description={description}>
        <div className="provider-list">{members.map((provider) => <ProviderCard key={provider.name} state={state} provider={provider} sdks={sdks} refreshed={providers.refresh} />)}</div>
      </SettingsSection>)}
    </Loading>
    {adding && presets.data !== undefined ? <AddProviderDialog presets={presets.data.presets} sdks={sdks} close={() => setAdding(false)} done={providers.refresh} /> : null}
  </>;
}
