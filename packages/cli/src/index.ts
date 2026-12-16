import { ConfigError, loadConfig, VIRTUAL_MODELS } from "@openmesh/core";
import { DEFAULT_LOCALE, isLocale, setLocale, t } from "@openmesh/i18n";
import { Command, CommanderError, Help } from "commander";
import { getConfigValue, parseConfigValue, setConfigValue } from "./config-file.js";
import { CliError, hasErrorCode } from "./errors.js";
import { publicationCommand } from "./publication.js";
import { readLastModel, readLogs, readServerStatus, startCliServer } from "./runtime.js";

export interface CliOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

class TranslatedHelp extends Help {
  override formatHelp(command: Command, helper: Help): string {
    return super
      .formatHelp(command, helper)
      .replace(/^Usage:/m, t("cli.help.usage"))
      .replace(/^Arguments:/m, t("cli.help.arguments"))
      .replace(/^Options:/m, t("cli.help.options"))
      .replace(/^Commands:/m, t("cli.help.commands"));
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof CliError) return t(error.key, error.params);
  if (error instanceof ConfigError) {
    const paths = error.issues.map(({ path }) => path).join(", ");
    return paths ? t("cli.error.configInvalidField", { path: paths }) : t("cli.error.configInvalid");
  }
  if (error instanceof CommanderError) return t("cli.error.usage");
  if (hasErrorCode(error, "EADDRINUSE")) return t("cli.error.portInUse");
  return t("cli.error.failed");
}

export async function runCli(argv: readonly string[], options: CliOptions = {}): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const out = options.out ?? ((text: string) => process.stdout.write(text));
  const err = options.err ?? ((text: string) => process.stderr.write(text));
  const print = (text: string) => out(`${text}\n`);
  const load = () => loadConfig({ cwd, ...(options.env && { env: options.env }) });
  setLocale(DEFAULT_LOCALE);
  try {
    setLocale(load().config.locale);
  } catch {
    // Help, about and config repair can run before the config loads successfully.
  }

  const program = new Command()
    .name("om")
    .description(t("cli.description"))
    .helpOption("-h, --help", t("cli.help.option"))
    .helpCommand(false)
    .exitOverride()
    .configureHelp({ formatHelp: TranslatedHelp.prototype.formatHelp })
    .configureOutput({ writeOut: out, writeErr: err, outputError: () => {} })
    .option("--about", t("cli.help.about"))
    .action(() => {
      if (program.opts<{ about?: boolean }>().about) print(t("cli.about"));
      else program.outputHelp();
    });

  program
    .command("server <action> [values...]")
    .description(t("cli.server.description"))
    .action(async (action: string, values: string[]) => {
      await publicationCommand(action, values, options.env ?? process.env, print);
    });

  program
    .command("serve")
    .description(t("cli.serve.description"))
    .action(async () => {
      const running = await startCliServer(cwd, load(), (line) => err(`${line}\n`));
      print(t("cli.serve.listening", { url: running.url }));
      const stop = () => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        void running.close().catch(() => {
          err(`${t("cli.error.failed")}\n`);
          process.exitCode = 1;
        });
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });

  program
    .command("models")
    .description(t("cli.models.description"))
    .action(() => {
      for (const model of VIRTUAL_MODELS) {
        print(
          t("cli.models.entry", {
            id: model.id,
            name: t(model.nameKey),
            description: t(model.descriptionKey),
          }),
        );
      }
    });

  program
    .command("status")
    .description(t("cli.status.description"))
    .action(async () => {
      const status = await readServerStatus(load());
      const model = await readLastModel(cwd);
      print(t("cli.status.server"));
      print(JSON.stringify(status, null, 2));
      print(model ? t("cli.status.lastModel", model) : t("cli.status.noModel"));
    });

  program
    .command("logs")
    .description(t("cli.logs.description"))
    .action(async () => {
      const logs = await readLogs(cwd);
      print(logs.length > 0 ? logs.join("\n") : t("cli.logs.empty"));
    });

  const config = program
    .command("config")
    .description(t("cli.config.description"))
    .helpCommand(false)
    .option("--lang <locale>", t("cli.config.lang"))
    .action(async () => {
      const locale = config.opts<{ lang?: string }>().lang;
      if (locale === undefined) {
        config.outputHelp();
        return;
      }
      if (!isLocale(locale)) throw new CliError("cli.error.invalidLanguage");
      await setConfigValue(cwd, "locale", locale);
      setLocale(locale);
      print(t("cli.config.saved", { key: "locale" }));
    });

  config
    .command("get")
    .description(t("cli.config.get"))
    .argument("<key>", t("cli.config.key"))
    .action((key: string) => print(JSON.stringify(getConfigValue(load().config, key), null, 2)));

  config
    .command("set")
    .description(t("cli.config.set"))
    .argument("<key>", t("cli.config.key"))
    .argument("<value>", t("cli.config.value"))
    .action(async (key: string, value: string) => {
      await setConfigValue(cwd, key, parseConfigValue(value));
      setLocale(load().config.locale);
      print(t("cli.config.saved", { key }));
    });

  for (const command of [...program.commands, ...config.commands]) {
    command.helpOption("-h, --help", t("cli.help.option")).exitOverride();
  }
  try {
    await program.parseAsync([...argv], { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) return 0;
    err(`${errorMessage(error)}\n`);
    return 1;
  }
}
