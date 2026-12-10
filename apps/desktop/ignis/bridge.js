// The same Ignis frontend runs in the standalone window and the embedded panel.
// Keep the desktop IPC and engine credentials in the OpenMesh parent.
(() => {
  let nextId = 0;
  const pending = new Map();
  const setTheme = (theme) => {
    document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
  };
  const connected = new Promise((resolve) => {
    function connect(event) {
      const port = event.ports[0];
      if (event.source !== window.parent || event.data?.type !== "openmesh:ignis" || !port) return;
      window.removeEventListener("message", connect);
      setTheme(event.data.theme);
      port.onmessage = ({ data }) => {
        if (data.theme) {
          setTheme(data.theme);
          return;
        }
        const reply = pending.get(data.id);
        if (!reply) return;
        pending.delete(data.id);
        if (typeof data.error === "string") reply.reject(new Error(data.error));
        else reply.resolve(data.result);
      };
      resolve(port);
    }
    window.addEventListener("message", connect);
  });
  async function request(input) {
    const port = await connected;
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      port.postMessage({ id, input });
    });
  }
  window.__TAURI__ = {
    core: {
      invoke(command, args) {
        switch (command) {
          case "api":
            return request({ ...args, operation: "api" });
          case "abrir_link":
            return request({ operation: "openLink", url: args.url });
          case "abrir_pasta":
            return request({ operation: "openFolder", which: args.qual });
          default:
            return Promise.reject(
              new Error(
                document.documentElement.lang === "en" ? "Command unavailable" : "Comando indisponível",
              ),
            );
        }
      },
    },
  };
  // The sandbox (no allow-modals) and the macOS webview both turn window.confirm() into an
  // instant "no". scripts/ignis-confirm.mjs points the Ignis calls here instead.
  window.openmeshConfirm = (message) =>
    new Promise((resolve) => {
      const english = document.documentElement.lang === "en";
      const dialog = document.createElement("dialog");
      dialog.className = "openmesh-confirm";
      const text = document.createElement("p");
      text.id = "openmesh-confirm-text";
      text.textContent = String(message);
      dialog.setAttribute("aria-labelledby", text.id);
      const actions = document.createElement("div");
      const choice = (label, className, answer) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = label;
        button.addEventListener("click", () => dialog.close(answer));
        actions.append(button);
        return button;
      };
      const cancel = choice(english ? "Cancel" : "Cancelar", "botao", "no");
      choice(english ? "Confirm" : "Confirmar", "botao primario", "yes");
      dialog.append(text, actions);
      // Escape closes the dialog with no answer, which counts as "no".
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(dialog.returnValue === "yes");
      });
      document.body.append(dialog);
      dialog.showModal();
      cancel.focus();
    });
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: (text) => request({ operation: "copy", text }) },
  });
})();
