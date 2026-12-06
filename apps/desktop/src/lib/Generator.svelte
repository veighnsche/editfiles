<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import type { PDFDocumentProxy } from "pdfjs-dist";
  import { convertFileSrc } from "@tauri-apps/api/core";

  type Mode = "invoice" | "receipt" | "quote" | "resume" | "qr" | "vcard";
  type PreviewResult = {
    path: string;
    bytes: number;
    pages: number;
    engine: string;
  };

  export let onNotify: (message: string) => void = () => {};

  const modes: Array<{ id: Mode; label: string }> = [
    { id: "invoice", label: "Invoice" },
    { id: "receipt", label: "Receipt" },
    { id: "quote", label: "Quote" },
    { id: "resume", label: "Résumé" },
    { id: "qr", label: "QR code" },
    { id: "vcard", label: "Contact" },
  ];

  function bootMode(): Mode {
    if (typeof window === "undefined") return "invoice";
    const value = (window as { __EF_GENERATOR_MODE?: unknown }).__EF_GENERATOR_MODE;
    const match = modes.find((entry) => entry.id === value);
    return match ? match.id : "invoice";
  }

  let mode: Mode = bootMode();

  function isoDay(offset = 0): string {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return date.toISOString().slice(0, 10);
  }

  function formatDate(iso: string): string {
    if (!iso) return "";
    const date = new Date(`${iso}T12:00:00`);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  }

  // Document fields
  let fromName = "Northwind Studio";
  let fromLines = "1200 Market Street\nSan Francisco, CA 94102\nhello@northwind.studio";
  let toName = "Acme Corporation";
  let toLines = "Accounts Payable\n1200 Market Street\nSan Francisco, CA 94102";
  let number = "INV-1042";
  let dateISO = isoDay();
  let dueISO = isoDay(30);
  let currency = "$";
  let discount = 0;
  let taxRate = 0;
  let notes = "Payment by bank transfer within 30 days. Thank you for your business.";
  let items = [
    { description: "Discovery workshop", quantity: 2, rate: 450 },
    { description: "Logo system", quantity: 1, rate: 1800 },
    { description: "Brand guidelines", quantity: 1, rate: 1200 },
  ];

  // Résumé fields
  let resumeName = "Avery Morgan";
  let resumeRole = "Product Designer";
  let resumeEmail = "avery@example.com";
  let resumePhone = "+1 415 555 0134";
  let resumeLocation = "San Francisco, CA";
  let resumeSummary =
    "Product designer with eight years of experience turning complex workflows into calm, legible interfaces. Comfortable from research through production.";
  let experience = [
    {
      role: "Senior Product Designer",
      company: "Northwind Studio",
      period: "2022 — present",
      details: "Led the design system and the cross-platform editor used by 40,000 people.",
    },
    {
      role: "Product Designer",
      company: "Field Notes",
      period: "2019 — 2022",
      details: "Shipped the research archive and the first mobile reading app.",
    },
  ];

  // QR fields
  let qrText = "https://example.com";
  let qrFormat: "png" | "svg" = "png";
  let qrSize = 512;
  let qrPreviewPath = "";
  let qrBytes = 0;
  let qrError = "";
  let qrTimer: number | undefined;

  // vCard fields
  let cardName = "Avery Morgan";
  let cardOrg = "Northwind Studio";
  let cardTitle = "Product Designer";
  let cardEmail = "avery@example.com";
  let cardPhone = "+1 415 555 0134";
  let cardWebsite = "https://example.com";
  let cardNote = "";

  // Preview state
  let previewPath = "";
  let previewBytes = 0;
  let previewPages = 0;
  let engine = "";
  let previewError = "";
  let generating = false;
  let previewCanvas: HTMLCanvasElement | undefined;
  let pdfDoc: PDFDocumentProxy | null = null;
  let previewTimer: number | undefined;
  let previewSeq = 0;
  let lastSnapshot = "";
  let resizeTimer: number | undefined;
  let previewPage = 1;

  $: isDocument =
    mode === "invoice" || mode === "receipt" || mode === "quote" || mode === "resume";
  $: docTitle =
    mode === "invoice" ? "Invoice" : mode === "receipt" ? "Receipt" : "Quote";

  function buildSnapshot(): string {
    return JSON.stringify({
      kind: mode,
      title: docTitle,
      number,
      date: formatDate(dateISO),
      due: formatDate(dueISO),
      currency: currency || "$",
      from: { name: fromName, lines: fromLines.split("\n").filter((line) => line.trim()) },
      to: { name: toName, lines: toLines.split("\n").filter((line) => line.trim()) },
      items: items.map((item) => ({
        description: item.description,
        quantity: Number(item.quantity) || 0,
        rate: Number(item.rate) || 0,
      })),
      discount: Number(discount) || 0,
      taxRate: Number(taxRate) || 0,
      notes,
      resume: {
        name: resumeName,
        role: resumeRole,
        email: resumeEmail,
        phone: resumePhone,
        location: resumeLocation,
        summary: resumeSummary,
        experience: experience.map((job) => ({ ...job })),
      },
    });
  }

  function queuePreview() {
    if (!isDocument) return;
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(() => {
      if (!isDocument) return;
      generating = true;
      void generatePreview(mode, buildSnapshot());
    }, 320);
  }

  function queueQrPreview() {
    window.clearTimeout(qrTimer);
    qrTimer = window.setTimeout(() => void generateQrPreview(), 320);
  }

  function onFormInput() {
    if (mode === "qr") queueQrPreview();
    else if (isDocument) queuePreview();
  }

  function structuredName(fullName: string): string {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return ";;;;";
    if (parts.length === 1) return `;${escapeVcard(parts[0])};;;`;
    const family = parts[parts.length - 1];
    const given = parts[0];
    const middle = parts.slice(1, -1).join(" ");
    return `${escapeVcard(family)};${escapeVcard(given)};${escapeVcard(middle)};;`;
  }

  $: vcard = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `N:${structuredName(cardName)}`,
    `FN:${escapeVcard(cardName)}`,
    cardOrg ? `ORG:${escapeVcard(cardOrg)}` : "",
    cardTitle ? `TITLE:${escapeVcard(cardTitle)}` : "",
    cardEmail ? `EMAIL:${escapeVcard(cardEmail)}` : "",
    cardPhone ? `TEL:${escapeVcard(cardPhone)}` : "",
    cardWebsite ? `URL:${escapeVcard(cardWebsite)}` : "",
    cardNote ? `NOTE:${escapeVcard(cardNote)}` : "",
    "END:VCARD",
  ]
    .filter(Boolean)
    .join("\r\n");

  onMount(() => {
    if (isDocument) queuePreview();
    else if (mode === "qr") queueQrPreview();

    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void renderCanvas(), 200);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  onDestroy(() => {
    window.clearTimeout(previewTimer);
    window.clearTimeout(qrTimer);
    window.clearTimeout(resizeTimer);
    void pdfDoc?.loadingTask.destroy().catch(() => {});
  });

  function setMode(next: Mode) {
    mode = next;
    previewSeq += 1;
    if (next === "qr") {
      qrError = "";
      queueQrPreview();
    } else if (next !== "vcard") {
      queuePreview();
    }
  }

  function addItem() {
    items = [...items, { description: "", quantity: 1, rate: 0 }];
    queuePreview();
  }

  function removeItem(index: number) {
    items = items.filter((_, position) => position !== index);
    queuePreview();
  }

  function addJob() {
    experience = [
      ...experience,
      { role: "", company: "", period: "", details: "" },
    ];
    queuePreview();
  }

  function removeJob(index: number) {
    experience = experience.filter((_, position) => position !== index);
    queuePreview();
  }

  async function generatePreview(kind: Mode, value: string) {
    const seq = ++previewSeq;
    generating = true;
    previewError = "";
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<PreviewResult>("generate_preview", {
        kind,
        data: value,
      });
      if (seq !== previewSeq) return;
      previewPath = result.path;
      previewBytes = result.bytes;
      previewPages = result.pages;
      engine = result.engine;
      lastSnapshot = value;
      await loadPdf(result.path);
    } catch (error) {
      if (seq === previewSeq) {
        previewError =
          typeof error === "string" ? error : "The preview could not be generated.";
      }
    } finally {
      if (seq === previewSeq) generating = false;
    }
  }

  async function loadPdf(path: string) {
    const pdfjs = await import("pdfjs-dist");
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

    const { invoke } = await import("@tauri-apps/api/core");
    const data = await invoke<ArrayBuffer>("read_pdf_bytes", { path });
    const loaded = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
    await pdfDoc?.loadingTask.destroy().catch(() => {});
    pdfDoc = loaded;
    previewPages = loaded.numPages;
    if (previewPage > loaded.numPages) previewPage = loaded.numPages;
    if (previewPage < 1) previewPage = 1;
    await tick();
    await renderCanvas();
  }

  async function renderCanvas() {
    if (!pdfDoc || !previewCanvas) return;
    try {
      const targetPage = Math.max(1, Math.min(previewPage, pdfDoc.numPages));
      const page = await pdfDoc.getPage(targetPage);
      const base = page.getViewport({ scale: 1 });
      const available = previewCanvas.parentElement?.clientWidth ?? 720;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = (Math.max(320, available - 48) / base.width) * dpr;
      const viewport = page.getViewport({ scale });
      previewCanvas.width = Math.ceil(viewport.width);
      previewCanvas.height = Math.ceil(viewport.height);
      previewCanvas.style.width = `${Math.ceil(viewport.width / dpr)}px`;
      previewCanvas.style.height = `${Math.ceil(viewport.height / dpr)}px`;
      const context = previewCanvas.getContext("2d");
      if (!context) return;
      await page.render({ canvas: previewCanvas, canvasContext: context, viewport }).promise;
    } catch {
      // A newer preview superseded this render.
    }
  }

  async function generateQrPreview() {
    qrError = "";
    if (!qrText.trim()) {
      qrPreviewPath = "";
      qrBytes = 0;
      return;
    }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ path: string; bytes: number }>("preview_qr", {
        text: qrText,
        size: qrSize,
      });
      qrPreviewPath = convertFileSrc(result.path);
      qrBytes = result.bytes;
    } catch (error) {
      qrPreviewPath = "";
      qrBytes = 0;
      qrError = typeof error === "string" ? error : "The QR preview failed.";
    }
  }

  function formatBytes(bytes: number): string {
    if (!bytes) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function safeName(value: string, fallback: string): string {
    const cleaned = value
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/\s+/g, " ")
      .slice(0, 64);
    return cleaned || fallback;
  }

  function documentFileName(): string {
    if (mode === "resume") return safeName(resumeName, "Resume");
    const label = mode === "invoice" ? "Invoice" : mode === "receipt" ? "Receipt" : "Quote";
    return `${label}-${safeName(number, "draft")}`;
  }

  export async function savePrimary() {
    if (isDocument) await savePdf();
    else if (mode === "qr") await saveQr();
    else await saveVcard();
  }

  function stepPreviewPage(delta: number) {
    if (!pdfDoc) return;
    const next = Math.max(1, Math.min(previewPage + delta, previewPages));
    if (next !== previewPage) {
      previewPage = next;
      void renderCanvas();
    }
  }

  async function savePdf() {
    if (generating) return;
    const currentSnapshot = buildSnapshot();
    if (previewTimer !== undefined || currentSnapshot !== lastSnapshot || !previewPath) {
      window.clearTimeout(previewTimer);
      previewTimer = undefined;
      await generatePreview(mode, currentSnapshot);
    }
    if (!previewPath) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${documentFileName()}.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", {
        source: previewPath,
        destination,
      });
      onNotify(`Saved ${documentFileName()}.pdf (${formatBytes(bytes)}). Nothing was uploaded.`);
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The PDF could not be saved.");
    }
  }

  function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
  }

  async function saveJson() {
    if (!lastSnapshot) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${documentFileName()}.json`,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (typeof destination !== "string") return;
      const pretty = JSON.stringify(JSON.parse(lastSnapshot), null, 2);
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("write_base64_file", {
        destination,
        data: bytesToBase64(new TextEncoder().encode(pretty)),
      });
      onNotify(`Saved the document data (${formatBytes(bytes)}).`);
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The data could not be saved.");
    }
  }

  async function saveQr() {
    if (!qrText.trim()) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `QR-code.${qrFormat}`,
        filters: [
          qrFormat === "svg"
            ? { name: "SVG", extensions: ["svg"] }
            : { name: "PNG", extensions: ["png"] },
        ],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ bytes: number }>("generate_qr", {
        text: qrText,
        format: qrFormat,
        destination,
        size: qrSize,
      });
      onNotify(`Saved the QR ${qrFormat.toUpperCase()} (${formatBytes(result.bytes)}).`);
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The QR image could not be saved.");
    }
  }

  function escapeVcard(value: string): string {
    return value
      .replace(/\\/g, "\\\\")
      .replace(/\n/g, "\\n")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,");
  }

  async function saveVcard() {
    if (!cardName.trim()) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: `${safeName(cardName, "Contact")}.vcf`,
        filters: [{ name: "vCard", extensions: ["vcf"] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("write_base64_file", {
        destination,
        data: bytesToBase64(new TextEncoder().encode(`${vcard}\r\n`)),
      });
      onNotify(`Saved the contact card (${formatBytes(bytes)}).`);
    } catch (error) {
      onNotify(typeof error === "string" ? error : "The contact card could not be saved.");
    }
  }
</script>

<section class="generator">
  <aside class="gen-form" aria-label="Document form" oninput={onFormInput} onchange={onFormInput}>
    <div class="gen-modes">
      {#each modes as entry}
        <button
          class="gen-mode"
          class:active={mode === entry.id}
          onclick={() => setMode(entry.id)}
        >{entry.label}</button>
      {/each}
    </div>

    {#if isDocument && mode === "resume"}
      <div class="form-block">
        <h3>Identity</h3>
        <label class="gfield">Full name<input bind:value={resumeName} /></label>
        <label class="gfield">Role<input bind:value={resumeRole} /></label>
        <label class="gfield">Email<input bind:value={resumeEmail} /></label>
        <label class="gfield">Phone<input bind:value={resumePhone} /></label>
        <label class="gfield">Location<input bind:value={resumeLocation} /></label>
      </div>
      <div class="form-block">
        <h3>Profile</h3>
        <label class="gfield">Summary<textarea rows="5" bind:value={resumeSummary}></textarea></label>
      </div>
      <div class="form-block">
        <h3>Experience <button class="mini" onclick={addJob}>Add role</button></h3>
        {#each experience as job, index}
          <div class="repeat">
            <div class="repeat-head">
              <span>Role {index + 1}</span>
              <button class="mini" onclick={() => removeJob(index)}>Remove</button>
            </div>
            <label class="gfield">Title<input bind:value={job.role} /></label>
            <label class="gfield">Company<input bind:value={job.company} /></label>
            <label class="gfield">Period<input bind:value={job.period} /></label>
            <label class="gfield">Details<textarea rows="3" bind:value={job.details}></textarea></label>
          </div>
        {/each}
      </div>
    {:else if isDocument}
      <div class="form-block">
        <h3>Parties</h3>
        <label class="gfield">From<input bind:value={fromName} /></label>
        <label class="gfield">From details<textarea rows="3" bind:value={fromLines}></textarea></label>
        <label class="gfield">To<input bind:value={toName} /></label>
        <label class="gfield">To details<textarea rows="3" bind:value={toLines}></textarea></label>
      </div>

      <div class="form-block">
        <h3>Details</h3>
        <div class="two">
          <label class="gfield">Number<input bind:value={number} /></label>
          <label class="gfield">Currency<input maxlength="3" bind:value={currency} /></label>
        </div>
        <div class="two">
          <label class="gfield">Date<input type="date" bind:value={dateISO} /></label>
          <label class="gfield">{mode === "quote" ? "Valid until" : "Due"}<input type="date" bind:value={dueISO} /></label>
        </div>
      </div>

      <div class="form-block">
        <h3>Items <button class="mini" onclick={addItem}>Add item</button></h3>
        {#each items as item, index}
          <div class="repeat">
            <div class="repeat-head">
              <span>Item {index + 1}</span>
              <button class="mini" onclick={() => removeItem(index)}>Remove</button>
            </div>
            <label class="gfield">Description<input bind:value={item.description} /></label>
            <div class="two">
              <label class="gfield">Qty<input type="number" min="0" step="1" bind:value={item.quantity} /></label>
              <label class="gfield">Rate<input type="number" min="0" step="0.01" bind:value={item.rate} /></label>
            </div>
          </div>
        {/each}
      </div>

      <div class="form-block">
        <h3>Totals and notes</h3>
        <div class="two">
          <label class="gfield">Discount %<input type="number" min="0" max="100" step="0.5" bind:value={discount} /></label>
          <label class="gfield">Tax %<input type="number" min="0" max="100" step="0.5" bind:value={taxRate} /></label>
        </div>
        <label class="gfield">Notes<textarea rows="3" bind:value={notes}></textarea></label>
      </div>
    {:else if mode === "qr"}
      <div class="form-block">
        <h3>Content</h3>
        <label class="gfield">Text or link<textarea rows="6" bind:value={qrText} placeholder="https://…"></textarea></label>
        <p class="hint">Encoded on this computer with a real QR encoder. PNG or SVG.</p>
      </div>
    {:else}
      <div class="form-block">
        <h3>Contact</h3>
        <label class="gfield">Name<input bind:value={cardName} /></label>
        <label class="gfield">Organisation<input bind:value={cardOrg} /></label>
        <label class="gfield">Title<input bind:value={cardTitle} /></label>
        <label class="gfield">Email<input bind:value={cardEmail} /></label>
        <label class="gfield">Phone<input bind:value={cardPhone} /></label>
        <label class="gfield">Website<input bind:value={cardWebsite} /></label>
        <label class="gfield">Note<textarea rows="3" bind:value={cardNote}></textarea></label>
      </div>
    {/if}
  </aside>

  <section class="gen-stage" aria-label="Live preview">
    {#if isDocument}
      <div class="gen-bar">
        <span>{generating ? "Generating…" : engine || "Typst"}</span>
        <span class="gen-bar-meta">
          {#if previewPages > 1}
            <button type="button" class="gen-page-btn" onclick={() => stepPreviewPage(-1)} disabled={previewPage <= 1} aria-label="Previous page">‹</button>
            <span>Page {previewPage} of {previewPages}</span>
            <button type="button" class="gen-page-btn" onclick={() => stepPreviewPage(1)} disabled={previewPage >= previewPages} aria-label="Next page">›</button>
            <span>·</span>
          {:else}
            <span>{previewPages} {previewPages === 1 ? "page" : "pages"} ·</span>
          {/if}
          <span>{formatBytes(previewBytes)}</span>
        </span>
      </div>
      <div class="paper-stage">
        {#if previewError}
          <div class="gen-empty">
            <b>Preview unavailable</b>
            <p>{previewError}</p>
          </div>
        {:else}
          <canvas
            bind:this={previewCanvas}
            class="preview-canvas"
            class:waiting={generating}
            aria-label="Generated PDF preview"
          ></canvas>
        {/if}
      </div>
    {:else if mode === "qr"}
      <div class="gen-bar">
        <span>QR code</span>
        <span>{formatBytes(qrBytes)}</span>
      </div>
      <div class="qr-stage">
        {#if qrError}
          <div class="gen-empty"><b>QR preview unavailable</b><p>{qrError}</p></div>
        {:else if qrPreviewPath}
          <img src={qrPreviewPath} alt="QR code preview" />
          <p>{qrText}</p>
        {:else}
          <p>Type a link or message to see the code.</p>
        {/if}
      </div>
    {:else}
      <div class="gen-bar">
        <span>Contact card</span>
        <span>vCard 3.0</span>
      </div>
      <div class="card-stage">
        <article class="contact-card">
          <p class="card-kicker">Contact</p>
          <h2>{cardName || "Unnamed contact"}</h2>
          <p class="card-role">{cardTitle}{#if cardTitle && cardOrg} · {/if}{cardOrg}</p>
          <dl>
            {#if cardEmail}<div><dt>Email</dt><dd>{cardEmail}</dd></div>{/if}
            {#if cardPhone}<div><dt>Phone</dt><dd>{cardPhone}</dd></div>{/if}
            {#if cardWebsite}<div><dt>Web</dt><dd>{cardWebsite}</dd></div>{/if}
            {#if cardNote}<div><dt>Note</dt><dd>{cardNote}</dd></div>{/if}
          </dl>
        </article>
        <pre class="vcard-code">{vcard}</pre>
      </div>
    {/if}
  </section>

  <aside class="gen-export" aria-label="Export">
    <p class="rail-title">Export</p>
    {#if isDocument}
      <p class="file-detail">Real PDF from Typst</p>
      <p class="file-detail">{formatBytes(previewBytes)} · {previewPages} {previewPages === 1 ? "page" : "pages"}</p>
      <button class="btn-primary btn-block" onclick={savePdf} disabled={!previewPath || generating}>
        Save PDF…
      </button>
      <button class="gen-secondary" onclick={saveJson} disabled={!lastSnapshot}>Save data (JSON)…</button>
      <p class="gen-note">Generated on this computer. Nothing is uploaded, and the form stays in this window.</p>
    {:else if mode === "qr"}
      <label class="gfield">Format
        <select bind:value={qrFormat}>
          <option value="png">PNG</option>
          <option value="svg">SVG</option>
        </select>
      </label>
      <label class="gfield">Size
        <select bind:value={qrSize}>
          <option value={256}>256 px</option>
          <option value={512}>512 px</option>
          <option value={1024}>1024 px</option>
        </select>
      </label>
      <button class="btn-primary btn-block" onclick={saveQr} disabled={!qrText.trim()}>
        Save QR…
      </button>
      <p class="gen-note">The preview is the same encoder that writes the file. PNG or SVG stays local.</p>
    {:else}
      <p class="file-detail">vCard 3.0</p>
      <p class="file-detail">{vcard.length} characters</p>
      <button class="btn-primary btn-block" onclick={saveVcard} disabled={!cardName.trim()}>
        Save contact (.vcf)…
      </button>
      <p class="gen-note">Opens in Contacts, Outlook and other address books. Nothing is uploaded.</p>
    {/if}
  </aside>
</section>

<style>
  .generator {
    flex: 1;
    display: grid;
    grid-template-columns: 340px minmax(0, 1fr) 220px;
    min-height: 0;
    background: var(--bg-canvas);
  }
  .gen-form {
    overflow: auto;
    padding: 14px;
    background: var(--bg-surface);
    border-right: 1px solid var(--border-subtle);
  }
  .gen-modes {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 3px;
    margin: 0 0 16px;
  }
  .gen-mode {
    height: 30px;
    padding: 0 4px;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    font: inherit;
    font-size: 10px;
    color: var(--text-secondary);
    cursor: pointer;
    white-space: nowrap;
  }
  .gen-mode:hover {
    background: var(--bg-subtle);
    color: var(--text-primary);
  }
  .gen-mode.active {
    background: var(--bg-subtle);
    border-color: var(--border-subtle);
    color: var(--text-primary);
    font-weight: 500;
  }
  .form-block {
    margin: 0 0 18px;
  }
  .form-block h3 {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin: 0 0 8px;
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--text-secondary);
  }
  .gfield {
    display: block;
    margin: 0 0 9px;
    font-size: 10px;
    color: var(--text-secondary);
  }
  .gfield input,
  .gfield textarea,
  .gfield select {
    width: 100%;
    margin-top: 3px;
    padding: 6px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    font: 400 var(--text-xs)/1.45 var(--font-ui);
    color: var(--text-primary);
  }
  .gfield textarea {
    min-height: 54px;
    resize: vertical;
  }
  .gfield input:focus,
  .gfield textarea:focus,
  .gfield select:focus {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .repeat {
    margin: 0 0 8px;
    padding: 8px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--bg-canvas);
  }
  .repeat-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin: 0 0 6px;
    font-size: 10px;
    color: var(--text-secondary);
  }
  .repeat .gfield:last-child {
    margin-bottom: 0;
  }
  .mini {
    padding: 0;
    border: 0;
    background: none;
    color: var(--action-primary);
    font: inherit;
    font-size: 10px;
    cursor: pointer;
  }
  .mini:hover {
    color: var(--action-primary-hover);
    text-decoration: underline;
  }
  .hint {
    margin: 4px 0 0;
    font-size: 10px;
    line-height: 1.5;
    color: var(--text-secondary);
  }
  .gen-stage {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .gen-bar {
    height: 40px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 16px;
    border-bottom: 1px solid var(--border-subtle);
    font-size: var(--text-xs);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  .paper-stage {
    flex: 1;
    overflow: auto;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 24px;
  }
  .preview-canvas {
    display: block;
    max-width: 100%;
    height: auto;
    background: #fff;
    box-shadow:
      0 1px 2px rgba(0, 0, 0, 0.08),
      0 14px 36px rgba(0, 0, 0, 0.14);
    transition: opacity 0.15s ease;
  }
  .preview-canvas.waiting {
    opacity: 0.45;
  }
  .gen-empty {
    max-width: 420px;
    margin: 10vh auto;
    padding: 20px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    font-size: var(--text-sm);
    line-height: 1.6;
    color: var(--text-secondary);
  }
  .gen-empty b {
    display: block;
    margin-bottom: 4px;
    color: var(--text-primary);
  }
  .gen-empty p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .qr-stage {
    flex: 1;
    overflow: auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    padding: 24px;
    text-align: center;
  }
  .qr-stage img {
    width: min(58vh, 420px);
    max-width: 100%;
    height: auto;
    padding: 16px;
    border-radius: 12px;
    background: #fff;
    box-shadow:
      0 1px 2px rgba(0, 0, 0, 0.08),
      0 14px 36px rgba(0, 0, 0, 0.14);
  }
  .qr-stage p {
    max-width: 480px;
    margin: 0;
    font-size: var(--text-xs);
    line-height: 1.6;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .card-stage {
    flex: 1;
    overflow: auto;
    padding: 32px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 18px;
  }
  .contact-card {
    width: min(440px, 100%);
    padding: 28px 30px;
    border-radius: 12px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    box-shadow:
      0 1px 2px rgba(0, 0, 0, 0.06),
      0 14px 36px rgba(0, 0, 0, 0.1);
  }
  .card-kicker {
    margin: 0 0 8px;
    font-size: 9px;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--text-secondary);
  }
  .contact-card h2 {
    margin: 0;
    font-family: var(--font-doc);
    font-size: 28px;
    font-weight: 500;
  }
  .card-role {
    margin: 4px 0 18px;
    font-size: var(--text-sm);
    color: var(--text-secondary);
  }
  .contact-card dl {
    margin: 0;
  }
  .contact-card dl div {
    display: grid;
    grid-template-columns: 64px 1fr;
    gap: 12px;
    padding: 7px 0;
    border-top: 1px solid var(--border-subtle);
    font-size: var(--text-xs);
  }
  .contact-card dt {
    color: var(--text-secondary);
  }
  .contact-card dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .vcard-code {
    width: min(440px, 100%);
    margin: 0;
    padding: 14px;
    border-radius: 8px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font: 400 10px/1.6 var(--font-mono);
    color: var(--text-secondary);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .gen-bar-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .gen-page-btn {
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    width: 22px;
    height: 20px;
    line-height: 1;
    padding: 0;
    cursor: pointer;
  }
  .gen-page-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .gen-export {
    overflow: auto;
    padding: 14px;
    background: var(--bg-surface);
    border-left: 1px solid var(--border-subtle);
  }
  .gen-export .file-detail {
    margin: 0 0 4px;
  }
  .gen-secondary {
    width: 100%;
    margin-top: 4px;
    padding: 8px 6px;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    font: 400 var(--text-xs)/1.4 var(--font-ui);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
  }
  .gen-secondary:hover {
    background: var(--bg-subtle);
  }
  .gen-secondary:disabled {
    color: var(--text-secondary);
    cursor: default;
  }
  .gen-note {
    margin: 12px 0 0;
    font-size: 10px;
    line-height: 1.55;
    color: var(--text-secondary);
  }
  .gen-export .btn-block {
    margin-top: 8px;
  }
</style>
