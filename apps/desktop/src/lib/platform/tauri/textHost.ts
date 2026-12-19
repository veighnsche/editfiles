import { formatBytes } from "../../format";
import { openMenu } from "../../menu";
import type { TextHost } from "../../workspaces/contracts";
import { withLineEnding, type TextDescription } from "../../workspaces/text/textFormat";
import { besideSource, describeWrite } from "./paths";
import { invokeSave, revertOnDisk, saveError, utf8Base64, writtenActions, type HostContext } from "./hostSupport";

export function createTextHost(context: HostContext): TextHost {
  let textBaseline = "";
  let textDescription: TextDescription | null = null;
  // UTF-8, LF or CRLF chosen with the Transform menu: how the next Save writes the file.
  let textFormat: { utf8?: boolean; lineEnding?: "LF" | "CRLF" } = {};
  let textCurrent = "";
  // The session `openLarge` opened, and what it said about the file.
  let large: {
    session: string;
    encoding: string;
    lineEnding: "LF" | "CRLF";
    readOnly: boolean;
  } | null = null;
  const textUnsaved = () => textCurrent !== textBaseline || !!textFormat.utf8 || !!textFormat.lineEnding;

  const host: TextHost = {
    async readText() {
      const { invoke } = await import("@tauri-apps/api/core");
      let text: string;
      try {
        // Rust checks the size before reading and refuses above the 64 MB edit cap with the
        // agreed read-only message. The window then opens it with openLarge instead.
        text = await invoke<string>("read_text_file", { path: context.doc.path });
      } catch (error) {
        throw new Error(typeof error === "string" ? error : "This file could not be read.");
      }
      text = text.replace(/\r\n?/g, "\n");
      textBaseline = text;
      textCurrent = text;
      textFormat = {};
      context.onUnsaved("text", false);
      return text;
    },
    async openLarge(options) {
      const { runTauriJob } = await import("./jobs");
      const info = await runTauriJob<{
        session: string;
        bytes: number;
        lines: number;
        encoding: string;
        lineEnding: "LF" | "CRLF";
        readOnly: boolean;
      }>("text_open", { path: context.doc.path }, options);
      large = { session: info.session, encoding: info.encoding, lineEnding: info.lineEnding, readOnly: info.readOnly };
      return {
        bytes: info.bytes,
        lines: info.lines,
        encoding: info.encoding,
        lineEnding: info.lineEnding,
        readOnly: info.readOnly,
      };
    },
    async lines(from, count) {
      if (!large) throw new Error("This file is not open for reading.");
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string[]>("text_lines", { session: large.session, from, count });
    },
    async search(query, options) {
      if (!large) throw new Error("This file is not open for reading.");
      const { runTauriJob } = await import("./jobs");
      return runTauriJob<{ line: number; preview: string }[]>(
        "text_search",
        { session: large.session, query, maxHits: 1000 },
        options,
      );
    },
    async closeLarge() {
      const session = large?.session;
      large = null;
      if (!session) return;
      const { invoke } = await import("@tauri-apps/api/core");
      try {
        await invoke("text_close", { session });
      } catch {
        // The session is already gone; there is nothing left to release.
      }
    },
    async loadWorking() {
      return null;
    },
    async saveWorking(text) {
      textCurrent = text;
      context.onUnsaved("text", textUnsaved());
    },
    async validateText(text, format) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("validate_text", { text, format });
    },
    async convertTextPreview(text, from, to, title) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("convert_text_preview", { text, from, to, title });
    },
    async convertText({ text, from, to, name, title }) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const extension = name.split(".").pop() ?? to;
      const destination = await save({
        defaultPath: besideSource(context.doc.path, name),
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("convert_text", { destination, source: context.doc.path, text, from, to, title });
      context.onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, writtenActions(context, destination));
      return true;
    },
    async markdownHtml(text) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("markdown_preview_html", { text });
    },
    async openUrl(url) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_external_url", { url });
    },
    setSaveFormat(format) {
      textFormat = { ...format };
      context.onUnsaved("text", textUnsaved());
    },
    async transformText(text, op) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("transform_text", { text, op });
    },
    noteChange(text) {
      textCurrent = text;
      context.onUnsaved("text", textUnsaved());
    },
    async saveCopy(text, suggestedName) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({ defaultPath: besideSource(context.doc.path, suggestedName) });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const written = await invoke<number>("write_base64_file", {
        destination,
        data: utf8Base64(withLineEnding(text, textFormat.lineEnding ?? textDescription?.lineEnding)),
        source: context.doc.path,
      });
      textBaseline = text;
      context.onUnsaved("text", false);
      context.onNotify(`Saved ${describeWrite(destination)} (${formatBytes(written)}).`, writtenActions(context, destination));
    },
    async save(text) {
      if (context.doc.untitled) {
        const saved = await context.saveUntitled(async (destination) => {
          await invokeSave<number>("write_base64_file", { destination, data: utf8Base64(text), source: context.doc.path });
        }, context.ext || "txt");
        if (saved) {
          textBaseline = text;
          context.onUnsaved("text", false);
        }
        return saved;
      }
      let result: { bytes: number; convertedToUtf8: boolean } | undefined;
      try {
        result = await invokeSave("save_text_in_place", { path: context.doc.path, text, utf8: !!textFormat.utf8, lineEnding: textFormat.lineEnding ?? null });
      } catch (error) {
        saveError(error, "The file could not be saved.");
      }
      textBaseline = text;
      context.onUnsaved("text", false);
      context.onNotify(
        result?.convertedToUtf8
          ? `Saved ${context.doc.name} as UTF-8, because some characters do not fit its old encoding.`
          : `Saved ${context.doc.name}.`,
      );
      return true;
    },
    async revert() {
      await revertOnDisk(context);
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
    notify(message) {
      context.onNotify(message);
    },
    async describeText() {
      if (context.doc.untitled) return { encoding: "UTF-8", lineEnding: "LF" };
      // A large file read with openLarge already told us how it is stored; do not read it
      // again just to describe it.
      if (large) {
        textDescription = { encoding: large.encoding, lineEnding: large.lineEnding };
        return textDescription;
      }
      const { invoke } = await import("@tauri-apps/api/core");
      textDescription = await invoke<TextDescription>("describe_text_file", { path: context.doc.path });
      return textDescription;
    },
  };
  return host;
}
