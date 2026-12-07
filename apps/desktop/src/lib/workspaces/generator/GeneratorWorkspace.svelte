<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { formatBytes as formatByteSize } from "../../format";
  import type { PDFDocumentProxy } from "pdfjs-dist";
  import type { GeneratorHost } from "./contracts";
  import {
    CURRENCIES,
    TEMPLATES,
    advanceNumber,
    buildSnapshot,
    emptyForm,
    exampleForm,
    fileStem,
    formDataFile,
    hasContent,
    isBillingMode,
    isPdfMode,
    isTemplateMode,
    loadDraft,
    missingHint,
    nextNumber,
    parseFormData,
    saveDraft,
    templateTitle,
    type TemplateForm,
    type TemplateMode,
  } from "./templates";

  type Mode = TemplateMode;

  export let host: GeneratorHost;
  /** The template to open with. */
  export let initialMode: Mode | undefined = undefined;
  /** Told the window title ("New invoice") whenever the template changes. */
  export let onTitle: (title: string) => void = () => {};

  const locale = typeof navigator === "undefined" ? "en-US" : navigator.language || "en-US";
  const web = host.surface === "web";

  function bootMode(): Mode {
    if (initialMode && isTemplateMode(initialMode)) return initialMode;
    if (typeof window === "undefined") return "invoice";
    const value = (window as { __EF_GENERATOR_MODE?: unknown }).__EF_GENERATOR_MODE;
    return isTemplateMode(value) ? value : "invoice";
  }

  /** The draft for `mode`, or an empty form with the next number. */
  function formFor(next: Mode): TemplateForm {
    return loadDraft(host.storage, next, locale) ?? emptyForm(next, { locale, number: nextNumber(host.storage, next) });
  }

  let mode: Mode = bootMode();
  let form: TemplateForm = formFor(mode);
  /** The form changed since the last file was written from it. */
  let unsaved = false;
  let draftTimer: number | undefined;
  let formDataInput: HTMLInputElement | undefined;

  // QR preview
  let qrPreviewPath = "";
  let qrBytes = 0;
  let qrError = "";
  let qrTimer: number | undefined;

  // PDF preview
  let previewData: Uint8Array | null = null;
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

  $: isDocument = isPdfMode(mode);
  $: billing = isBillingMode(mode);
  $: filled = hasContent(form, mode);
  $: onTitle(templateTitle(mode));

  function markUnsaved(next: boolean) {
    if (unsaved === next) return;
    unsaved = next;
    host.setUnsaved?.(next);
  }

  function queueDraft() {
    window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(() => saveDraft(host.storage, mode, form), 400);
  }

  function queuePreview() {
    if (!isDocument) return;
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(() => {
      previewTimer = undefined;
      if (!isDocument) return;
      generating = true;
      void generatePreview(mode, buildSnapshot(form, mode, locale));
    }, 320);
  }

  function queueQrPreview() {
    window.clearTimeout(qrTimer);
    qrTimer = window.setTimeout(() => void generateQrPreview(), 320);
  }

  function refresh() {
    if (mode === "qr") queueQrPreview();
    else if (isDocument) queuePreview();
  }

  /** Every edit: keep the draft, refresh the preview, and remember there is unsaved work. */
  function changed() {
    form = form;
    queueDraft();
    markUnsaved(hasContent(form, mode));
    refresh();
  }

  function escapeVcard(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");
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
    `N:${structuredName(form.cardName)}`,
    `FN:${escapeVcard(form.cardName)}`,
    form.cardOrg ? `ORG:${escapeVcard(form.cardOrg)}` : "",
    form.cardTitle ? `TITLE:${escapeVcard(form.cardTitle)}` : "",
    form.cardEmail ? `EMAIL:${escapeVcard(form.cardEmail)}` : "",
    form.cardPhone ? `TEL:${escapeVcard(form.cardPhone)}` : "",
    form.cardWebsite ? `URL:${escapeVcard(form.cardWebsite)}` : "",
    form.cardNote ? `NOTE:${escapeVcard(form.cardNote)}` : "",
    "END:VCARD",
  ]
    .filter(Boolean)
    .join("\r\n");

  onMount(() => {
    refresh();
    markUnsaved(hasContent(form, mode));
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void renderCanvas(), 200);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  });

  onDestroy(() => {
    if (draftTimer !== undefined) {
      window.clearTimeout(draftTimer);
      saveDraft(host.storage, mode, form);
    }
    window.clearTimeout(previewTimer);
    window.clearTimeout(qrTimer);
    window.clearTimeout(resizeTimer);
    host.setUnsaved?.(false);
    void pdfDoc?.loadingTask.destroy().catch(() => {});
  });

  /** Switch template. The current form is kept as that template's draft. */
  export function setMode(next: Mode) {
    if (next === mode) return;
    window.clearTimeout(draftTimer);
    saveDraft(host.storage, mode, form);
    mode = next;
    form = formFor(next);
    previewSeq += 1;
    previewData = null;
    lastSnapshot = "";
    qrError = "";
    markUnsaved(hasContent(form, mode));
    refresh();
  }

  /** Replace the whole form, with Undo in the notice. */
  function replaceForm(next: TemplateForm, message: string) {
    const before = form;
    form = next;
    changed();
    host.notify(message, [
      {
        label: "Undo",
        run: () => {
          form = before;
          changed();
        },
      },
    ]);
  }

  function fillExample() {
    replaceForm(exampleForm(mode, form), "Filled with example data.");
  }

  function clearForm() {
    replaceForm(emptyForm(mode, { locale, number: form.number }), "Cleared the form.");
  }

  function addItem() {
    form.items = [...form.items, { description: "", quantity: 1, rate: 0 }];
    changed();
  }

  function removeItem(index: number) {
    const before = form.items;
    form.items = form.items.filter((_, position) => position !== index);
    changed();
    host.notify("Removed the item.", [{ label: "Undo", run: () => { form.items = before; changed(); } }]);
  }

  function addJob() {
    form.experience = [...form.experience, { role: "", company: "", period: "", details: "" }];
    changed();
  }

  function removeJob(index: number) {
    const before = form.experience;
    form.experience = form.experience.filter((_, position) => position !== index);
    changed();
    host.notify("Removed the role.", [{ label: "Undo", run: () => { form.experience = before; changed(); } }]);
  }

  async function generatePreview(kind: Mode, value: string) {
    const seq = ++previewSeq;
    generating = true;
    previewError = "";
    try {
      const result = await host.renderDocument(kind, value);
      if (seq !== previewSeq) return;
      previewData = result.bytes;
      previewBytes = result.bytes.length;
      engine = result.engine ?? "Typst";
      lastSnapshot = value;
      await loadPdf(result.bytes);
    } catch (error) {
      if (seq === previewSeq) {
        previewError = error instanceof Error ? error.message : "The preview could not be generated.";
      }
    } finally {
      if (seq === previewSeq) generating = false;
    }
  }

  async function loadPdf(data: Uint8Array) {
    const pdfjs = await import("pdfjs-dist");
    const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

    const loaded = await pdfjs.getDocument({ data: data.slice() }).promise;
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
    if (!form.qrText.trim()) {
      qrPreviewPath = "";
      qrBytes = 0;
      return;
    }
    try {
      const result = await host.renderQrPreview(form.qrText, form.qrSize);
      qrPreviewPath = result.url;
      qrBytes = result.bytes;
    } catch (error) {
      qrPreviewPath = "";
      qrBytes = 0;
      qrError = error instanceof Error ? error.message : "The QR preview failed.";
    }
  }

  function formatBytes(bytes: number): string {
    return bytes ? formatByteSize(bytes) : "—";
  }

  /** Save PDF… / Create PDF, Save QR code…, Save contact card…: the template's file. */
  export async function savePrimary(): Promise<boolean> {
    if (isDocument) return savePdf();
    if (mode === "qr") return saveQr();
    return saveVcard();
  }

  /** True while the form holds work that was not written to a file. */
  export function hasUnsavedWork(): boolean {
    return unsaved;
  }

  function stepPreviewPage(delta: number) {
    if (!pdfDoc) return;
    const next = Math.max(1, Math.min(previewPage + delta, previewPages));
    if (next !== previewPage) {
      previewPage = next;
      void renderCanvas();
    }
  }

  /** After a file is written: the next document continues the numbering. */
  function wrote() {
    advanceNumber(host.storage, mode, form.number);
    markUnsaved(false);
  }

  async function savePdf(): Promise<boolean> {
    if (generating) return false;
    const hint = missingHint(form, mode);
    const currentSnapshot = buildSnapshot(form, mode, locale);
    if (previewTimer !== undefined || currentSnapshot !== lastSnapshot || !previewData) {
      window.clearTimeout(previewTimer);
      previewTimer = undefined;
      await generatePreview(mode, currentSnapshot);
    }
    if (!previewData) return false;
    try {
      const name = await host.saveBytes(`${fileStem(form, mode)}.pdf`, previewData);
      if (!name) return false;
      wrote();
      const where = web ? `Created ${name} in Files.` : `Saved ${name}.`;
      host.notify(hint ? `${where} ${hint}` : where);
      return true;
    } catch (error) {
      host.notify(error instanceof Error ? error.message : "The PDF could not be saved.");
      return false;
    }
  }

  async function saveFormData() {
    try {
      const bytes = new TextEncoder().encode(formDataFile(form, mode));
      const name = await host.saveBytes(`${fileStem(form, mode)} form.json`, bytes);
      if (!name) return;
      markUnsaved(false);
      host.notify(web ? `Downloaded ${name}. Open form data reads it back.` : `Saved ${name}. Open form data reads it back.`);
    } catch (error) {
      host.notify(error instanceof Error ? error.message : "The form data could not be saved.");
    }
  }

  async function openFormData(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const opened = parseFormData(await file.text(), locale);
      window.clearTimeout(draftTimer);
      saveDraft(host.storage, mode, form);
      mode = opened.mode;
      form = opened.form;
      previewData = null;
      lastSnapshot = "";
      changed();
      host.notify(`Opened ${file.name}.`);
    } catch (error) {
      host.notify(error instanceof Error ? error.message : "That form data could not be read.");
    }
  }

  async function saveQr(): Promise<boolean> {
    if (!form.qrText.trim()) return false;
    try {
      const name = await host.saveQr(form.qrText, form.qrFormat, form.qrSize, `QR code.${form.qrFormat}`);
      if (!name) return false;
      wrote();
      host.notify(web ? `Created ${name} in Files.` : `Saved ${name}.`);
      return true;
    } catch (error) {
      host.notify(error instanceof Error ? error.message : "The QR image could not be saved.");
      return false;
    }
  }

  async function saveVcard(): Promise<boolean> {
    if (!form.cardName.trim()) return false;
    try {
      const bytes = new TextEncoder().encode(`${vcard}\r\n`);
      const name = await host.saveBytes(`${fileStem(form, mode)}.vcf`, bytes);
      if (!name) return false;
      wrote();
      host.notify(web ? `Downloaded ${name}.` : `Saved ${name}.`);
      return true;
    } catch (error) {
      host.notify(error instanceof Error ? error.message : "The contact card could not be saved.");
      return false;
    }
  }
</script>

<section class="generator">
  <aside class="gen-form" aria-label="Form" oninput={changed} onchange={changed}>
    <div class="gen-modes" role="tablist" aria-label="Template">
      {#each TEMPLATES as entry}
        <button
          type="button"
          class="gen-mode"
          role="tab"
          aria-selected={mode === entry.id}
          class:active={mode === entry.id}
          onclick={() => setMode(entry.id)}
        >{entry.label}</button>
      {/each}
    </div>

    <div class="gen-tools">
      <button type="button" class="mini" onclick={fillExample}>Fill with example</button>
      <button type="button" class="mini" onclick={clearForm} disabled={!filled}>Clear</button>
    </div>

    {#if mode === "resume"}
      <div class="form-block">
        <h3>Identity</h3>
        <label class="gfield">Full name<input bind:value={form.resumeName} placeholder="Your name" /></label>
        <label class="gfield">Role<input bind:value={form.resumeRole} placeholder="What you do" /></label>
        <label class="gfield">Email<input type="email" bind:value={form.resumeEmail} placeholder="you@example.com" /></label>
        <label class="gfield">Phone<input bind:value={form.resumePhone} /></label>
        <label class="gfield">Location<input bind:value={form.resumeLocation} placeholder="City, country" /></label>
      </div>
      <div class="form-block">
        <h3>Profile</h3>
        <label class="gfield">Summary<textarea rows="5" bind:value={form.resumeSummary} placeholder="Two or three sentences about your work"></textarea></label>
      </div>
      <div class="form-block">
        <h3>Experience <button type="button" class="mini" onclick={addJob}>Add role</button></h3>
        {#each form.experience as job, index}
          <div class="repeat">
            <div class="repeat-head">
              <span>Role {index + 1}</span>
              <button type="button" class="mini" onclick={() => removeJob(index)}>Remove</button>
            </div>
            <label class="gfield">Title<input bind:value={job.role} /></label>
            <label class="gfield">Company<input bind:value={job.company} /></label>
            <label class="gfield">Period<input bind:value={job.period} placeholder="2022 — present" /></label>
            <label class="gfield">Details<textarea rows="3" bind:value={job.details}></textarea></label>
          </div>
        {/each}
      </div>
    {:else if mode === "document"}
      <div class="form-block">
        <h3>Document</h3>
        <label class="gfield">Title<input bind:value={form.docTitle} placeholder="Title" /></label>
        <label class="gfield">Text<textarea rows="14" bind:value={form.docBody} placeholder="Type here. A blank line starts a new paragraph."></textarea></label>
        <label class="gfield">Paper
          <select bind:value={form.paper}>
            <option value="a4">A4</option>
            <option value="us-letter">Letter</option>
          </select>
        </label>
      </div>
    {:else if billing}
      <div class="form-block">
        <h3>{mode === "receipt" ? "Payment" : "Parties"}</h3>
        <label class="gfield">From<input bind:value={form.fromName} placeholder="Your business name" /></label>
        <label class="gfield">From details<textarea rows="3" bind:value={form.fromLines} placeholder="Address, email, tax number"></textarea></label>
        <label class="gfield">{mode === "receipt" ? "Received from" : mode === "quote" ? "Prepared for" : "Bill to"}<input bind:value={form.toName} placeholder="Client name" /></label>
        <label class="gfield">{mode === "receipt" ? "Payer details" : "Client details"}<textarea rows="3" bind:value={form.toLines} placeholder="Address"></textarea></label>
      </div>

      <div class="form-block">
        <h3>Details</h3>
        <div class="two">
          <label class="gfield">Number<input bind:value={form.number} /></label>
          <label class="gfield">Currency
            <select bind:value={form.currency}>
              {#each CURRENCIES as code}<option value={code}>{code}</option>{/each}
            </select>
          </label>
        </div>
        <div class="two">
          <label class="gfield">{mode === "receipt" ? "Paid on" : "Date"}<input type="date" bind:value={form.dateISO} /></label>
          {#if mode === "receipt"}
            <label class="gfield">Payment method<input bind:value={form.paymentMethod} placeholder="Card, cash, transfer" /></label>
          {:else}
            <label class="gfield">{mode === "quote" ? "Valid until" : "Due"}<input type="date" bind:value={form.dueISO} /></label>
          {/if}
        </div>
        <label class="gfield">Paper
          <select bind:value={form.paper}>
            <option value="a4">A4</option>
            <option value="us-letter">Letter</option>
          </select>
        </label>
      </div>

      <div class="form-block">
        <h3>Items <button type="button" class="mini" onclick={addItem}>Add item</button></h3>
        {#each form.items as item, index}
          <div class="repeat">
            <div class="repeat-head">
              <span>Item {index + 1}</span>
              <button type="button" class="mini" onclick={() => removeItem(index)}>Remove</button>
            </div>
            <label class="gfield">Description<input bind:value={item.description} placeholder="What you provided" /></label>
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
          <label class="gfield">Discount %<input type="number" min="0" max="100" step="0.5" bind:value={form.discount} /></label>
          <label class="gfield">Tax %<input type="number" min="0" max="100" step="0.5" bind:value={form.taxRate} /></label>
        </div>
        <label class="gfield">Notes<textarea rows="3" bind:value={form.notes} placeholder={mode === "invoice" ? "Payment terms" : ""}></textarea></label>
      </div>
    {:else if mode === "qr"}
      <div class="form-block">
        <h3>Content</h3>
        <label class="gfield">Text or link<textarea rows="6" bind:value={form.qrText} placeholder="https://…"></textarea></label>
        <p class="hint">Encoded on this computer with a real QR encoder. PNG or SVG.</p>
      </div>
    {:else}
      <div class="form-block">
        <h3>Contact</h3>
        <label class="gfield">Name<input bind:value={form.cardName} placeholder="Full name" /></label>
        <label class="gfield">Organisation<input bind:value={form.cardOrg} /></label>
        <label class="gfield">Title<input bind:value={form.cardTitle} /></label>
        <label class="gfield">Email<input type="email" bind:value={form.cardEmail} /></label>
        <label class="gfield">Phone<input bind:value={form.cardPhone} /></label>
        <label class="gfield">Website<input bind:value={form.cardWebsite} placeholder="https://…" /></label>
        <label class="gfield">Note<textarea rows="3" bind:value={form.cardNote}></textarea></label>
      </div>
    {/if}
  </aside>

  <section class="gen-stage" aria-label="Live preview">
    {#if isDocument}
      <div class="gen-bar">
        <span>{generating ? "Generating…" : engine || "Typst"}</span>
        <span class="gen-bar-meta">
          {#if previewPages > 1}
            <button type="button" class="gen-page-btn" onclick={() => stepPreviewPage(-1)} disabled={previewPage <= 1} aria-label="Previous page"><svg aria-hidden="true" class="ico flip" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg></button>
            <span>Page {previewPage} of {previewPages}</span>
            <button type="button" class="gen-page-btn" onclick={() => stepPreviewPage(1)} disabled={previewPage >= previewPages} aria-label="Next page"><svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg></button>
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
            aria-label="PDF preview"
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
          <p>{form.qrText}</p>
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
          <h2>{form.cardName || "Unnamed contact"}</h2>
          <p class="card-role">{form.cardTitle}{#if form.cardTitle && form.cardOrg} · {/if}{form.cardOrg}</p>
          <dl>
            {#if form.cardEmail}<div><dt>Email</dt><dd>{form.cardEmail}</dd></div>{/if}
            {#if form.cardPhone}<div><dt>Phone</dt><dd>{form.cardPhone}</dd></div>{/if}
            {#if form.cardWebsite}<div><dt>Web</dt><dd>{form.cardWebsite}</dd></div>{/if}
            {#if form.cardNote}<div><dt>Note</dt><dd>{form.cardNote}</dd></div>{/if}
          </dl>
        </article>
        <pre class="vcard-code">{vcard}</pre>
      </div>
    {/if}
  </section>

  <aside class="gen-export" aria-label="Save">
    <p class="rail-title">{templateTitle(mode)}</p>
    {#if isDocument}
      <p class="file-detail">{previewPages} {previewPages === 1 ? "page" : "pages"} · {formatBytes(previewBytes)}</p>
      <button class="btn-primary btn-block" onclick={() => void savePdf()} disabled={!previewData || generating}>
        {web ? "Create PDF" : "Save PDF…"}
      </button>
    {:else if mode === "qr"}
      <label class="gfield">Format
        <select bind:value={form.qrFormat} onchange={changed}>
          <option value="png">PNG</option>
          <option value="svg">SVG</option>
        </select>
      </label>
      <label class="gfield">Size
        <select bind:value={form.qrSize} onchange={changed}>
          <option value={256}>256 px</option>
          <option value={512}>512 px</option>
          <option value={1024}>1024 px</option>
        </select>
      </label>
      <button class="btn-primary btn-block" onclick={() => void saveQr()} disabled={!form.qrText.trim()}>
        {web ? "Create QR image" : "Save QR code…"}
      </button>
    {:else}
      <p class="file-detail">vCard 3.0 · {vcard.length} characters</p>
      <button class="btn-primary btn-block" onclick={() => void saveVcard()} disabled={!form.cardName.trim()}>
        {web ? "Download contact card (.vcf)" : "Save contact card…"}
      </button>
    {/if}
    <button type="button" class="btn-outline btn-block" onclick={() => void saveFormData()}>Save form data…</button>
    <button type="button" class="btn-outline btn-block" onclick={() => formDataInput?.click()}>Open form data…</button>
    <input bind:this={formDataInput} type="file" accept=".json,application/json" hidden onchange={openFormData} />
    <p class="gen-note">
      Made on this computer; nothing is uploaded. Your draft is kept {web ? "in this browser" : "on this computer"} and comes back next time.
    </p>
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
    font-size: var(--text-xs);
    color: var(--text-secondary);
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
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
  .gen-tools {
    display: flex;
    gap: 12px;
    margin: 0 0 16px;
  }
  .mini:disabled {
    color: var(--text-secondary);
    text-decoration: none;
    cursor: default;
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
    font-size: var(--text-2xs);
    color: var(--text-secondary);
  }
  .gfield input,
  .gfield textarea,
  .gfield select {
    width: 100%;
    height: 32px;
    margin-top: 3px;
    padding: 0 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    font: 400 var(--text-xs)/1.45 var(--font-ui);
    color: var(--text-primary);
  }
  .gfield textarea {
    height: auto;
    padding: 6px 8px;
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
    margin: 0 0 16px;
  }
  .repeat-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin: 0 0 6px;
    font-size: var(--text-2xs);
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
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .mini:hover {
    color: var(--action-primary-hover);
    text-decoration: underline;
  }
  .hint {
    margin: 4px 0 0;
    font-size: var(--text-2xs);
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
    background: var(--paper);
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
    border-radius: var(--radius-dialog);
    background: var(--paper);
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
    font-size: var(--text-2xs);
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
    font: 400 var(--text-2xs)/1.6 var(--font-mono);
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
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    padding: 0;
    cursor: pointer;
  }
  .gen-page-btn .ico {
    width: 14px;
    height: 14px;
  }
  .gen-page-btn .flip {
    transform: scaleX(-1);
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
    font-size: var(--text-xs);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }
  .gen-note {
    margin: 12px 0 0;
    font-size: var(--text-2xs);
    line-height: 1.55;
    color: var(--text-secondary);
  }
  .gen-export .btn-block {
    margin-top: 8px;
  }
</style>
