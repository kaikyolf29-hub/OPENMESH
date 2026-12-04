import type {
  BudgetRule,
  BudgetState,
  DesktopClient,
  ModelId,
  Snapshot,
  SyncData,
} from "./desktop-client.js";

/** When this device last matched the account, as the account's `updatedAt`. */
export const SYNCED_AT = "openmesh-account-synced-at";

type Store = Pick<Storage, "getItem" | "setItem">;

const rulesOf = (budgets: BudgetState[]): BudgetRule[] =>
  budgets.map(({ periodStart: _, spentMicros: __, reservedMicros: ___, alerted: ____, ...rule }) => rule);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const proReady = (data: Snapshot) => data.inspector && data.license === "active";

/** This device's profiles, limits (with an active Pro) and privacy switch. */
async function localData(client: DesktopClient, data: Snapshot): Promise<SyncData> {
  return {
    profiles: data.profiles,
    noTraining: data.noTraining ?? false,
    ...(proReady(data) && { budgets: rulesOf(await client.run("budgets", undefined)) }),
  };
}

/** Sends this device's settings to the account. */
export async function pushAccount(client: DesktopClient, store: Store = localStorage) {
  const data = await client.run("snapshot", undefined);
  const { updatedAt } = await client.run("account_sync", { data: await localData(client, data) });
  if (updatedAt) store.setItem(SYNCED_AT, String(updatedAt));
}

async function applyRemote(client: DesktopClient, local: Snapshot, remote: SyncData) {
  for (const [id, profile] of Object.entries(remote.profiles ?? {})) {
    if (!profile || same(profile, local.profiles[id as ModelId])) continue;
    // A profile naming providers this device lacks is refused; the others still apply.
    await client.run("save_profile", { id: id as ModelId, profile }).catch(() => undefined);
  }
  if (remote.noTraining !== undefined && remote.noTraining !== (local.noTraining ?? false))
    await client.run("set_privacy", { noTraining: remote.noTraining });
  if (remote.budgets && proReady(local)) {
    const current = rulesOf(await client.run("budgets", undefined));
    if (!same(current, remote.budgets))
      await client.run("save_budgets", remote.budgets).catch(() => undefined);
  }
}

/**
 * Brings this device and the account together: activates the account's Pro license here, then
 * takes the account's settings when they changed since this device last synced, else sends this
 * device's. Last write wins; nothing secret is sent (provider keys stay on the device).
 */
export async function syncAccount(client: DesktopClient, store: Store = localStorage) {
  let data = await client.run("snapshot", undefined);
  const account = await client.run("account", undefined);
  if (account.license && data.license !== "active" && data.license !== "unavailable") {
    await client.run("activate_license", { license: account.license.key }).catch(() => undefined);
    data = await client.run("snapshot", undefined);
  }
  const remote = await client.run("account_sync", {});
  const last = Number(store.getItem(SYNCED_AT) ?? 0);
  if (remote.data && remote.updatedAt && remote.updatedAt > last) {
    await applyRemote(client, data, remote.data);
    store.setItem(SYNCED_AT, String(remote.updatedAt));
    return "pulled" as const;
  }
  await pushAccount(client, store);
  return "pushed" as const;
}

const SYNCED_COMMANDS = new Set(["save_profile", "save_budgets", "set_privacy"]);

/** Wraps the client so local changes reach the account a moment after they are saved. */
export function syncingClient(
  client: DesktopClient,
  signedIn: () => boolean,
  options: { store?: Store; delayMs?: number } = {},
): DesktopClient {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    preview: client.preview,
    async run(method, input) {
      const output = await client.run(method, input);
      if (SYNCED_COMMANDS.has(method) && signedIn()) {
        clearTimeout(timer);
        const push = () => pushAccount(client, options.store ?? localStorage).catch(() => undefined);
        timer = setTimeout(push, options.delayMs ?? 1500);
      }
      return output;
    },
  };
}
