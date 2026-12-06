<script lang="ts">
  import { get } from "svelte/store";
  import { addGeneratedDoc, deskMetrics, openDoc } from "./state";
  import { showToast } from "./ui";
  import { generateTypstPdf } from "./typstCore";
  import { qrPng, qrSvg } from "./qrCoreWasm";

  type Mode = "invoice" | "receipt" | "quote" | "resume" | "qr" | "vcard";

  const MODES: Array<{ id: Mode; label: string }> = [
    { id: "invoice", label: "Invoice" },
    { id: "receipt", label: "Receipt" },
    { id: "quote", label: "Quote" },
    { id: "resume", label: "Résumé" },
    { id: "qr", label: "QR code" },
    { id: "vcard", label: "Contact" },
  ];

  function isoDay(offset = 0): string {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return date.toISOString().slice(0, 10);
  }

  let mode: Mode = "invoice";
  let busy = "";
  let status = "";
  let error = "";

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

  let resumeName = "Avery Morgan";
  let resumeRole = "Product Designer";
  let resumeEmail = "avery@example.com";
  let resumePhone = "+1 415 555 0134";
  let resumeLocation = "San Francisco, CA";
  let resumeSummary =
    "Product designer with eight years of experience turning complex workflows into calm, legible interfaces.";
  let experience = [
    { role: "Senior Product Designer", company: "Northwind Studio", period: "2022 — present", details: "Led the design system and the cross-platform editor." },
    { role: "Product Designer", company: "Field Notes", period: "2019 — 2022", details: "Shipped the research archive and the first mobile reading app." },
  ];

  let qrText = "https://example.com";
  let qrFormat: "png" | "svg" = "png";
  let qrSize = 512;

  let cardName = "Avery Morgan";
  let cardOrg = "Northwind Studio";
  let cardTitle = "Product Designer";
  let cardEmail = "avery@example.com";
  let cardPhone = "+1 415 555 0134";
  let cardWebsite = "https://example.com";
  let cardNote = "";

  $: isDocument = mode === "invoice" || mode === "receipt" || mode === "quote" || mode === "resume";

  function formatDate(iso: string): string {
    if (!iso) return "";
    const date = new Date(`${iso}T12:00:00`);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  }

  function documentData() {
    return {
      kind: mode,
      title: mode === "invoice" ? "Invoice" : mode === "receipt" ? "Receipt" : "Quote",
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
    };
  }

  async function openGenerated(name: string, bytes: Uint8Array, mime: string, kind: "pdf" | "image", ext: string, message: string) {
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime });
    const next = await addGeneratedDoc(name, blob, kind, ext);
    const { w, h } = get(deskMetrics);
    openDoc(next.id, w, h);
    status = "";
    showToast(message);
  }

  async function generateDocument() {
    if (busy) return;
    busy = "generate";
    status = "Preparing the document engine…";
    error = "";
    try {
      const pdf = await generateTypstPdf(documentData());
      const stem = mode === "resume" ? resumeName.replace(/\s+/g, "-").toLowerCase() : `${mode}-${number || "document"}`;
      await openGenerated(`${stem || "document"}.pdf`, pdf, "application/pdf", "pdf", "pdf", "Generated the PDF. The original files are untouched.");
    } catch (err) {
      error = err instanceof Error ? err.message : "The document could not be generated.";
      status = "";
    } finally {
      busy = "";
    }
  }

  function escapeVcard(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
  }

  function structuredName(fullName: string): string {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return ";;;;";
    if (parts.length === 1) return `;${parts[0]};;;`;
    const family = parts[parts.length - 1];
    const given = parts[0];
    const middle = parts.slice(1, -1).join(" ");
    return `${family};${given};${middle};;`;
  }

  function vcardValue(): string {
    return [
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
    ].filter(Boolean).join("\r\n");
  }

  async function generateQr() {
    if (busy) return;
    const text = mode === "vcard" ? vcardValue() : qrText;
    busy = "qr";
    status = "Generating the QR code…";
    error = "";
    try {
      if (qrFormat === "svg") {
        const svg = await qrSvg(text, qrSize);
        await openGenerated(
          "qr-code.svg",
          new TextEncoder().encode(svg),
          "image/svg+xml",
          "image",
          "svg",
          "Saved the QR code. Nothing left this device.",
        );
      } else {
        const png = await qrPng(text, qrSize);
        await openGenerated("qr-code.png", png, "image/png", "image", "png", "Saved the QR code. Nothing left this device.");
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "The QR code could not be generated.";
      status = "";
    } finally {
      busy = "";
    }
  }

  function addItem() {
    items = [...items, { description: "", quantity: 1, rate: 0 }];
  }

  function removeItem(index: number) {
    if (items.length <= 1) return;
    items = items.filter((_, position) => position !== index);
  }

  function addExperience() {
    experience = [...experience, { role: "", company: "", period: "", details: "" }];
  }

  function removeExperience(index: number) {
    experience = experience.filter((_, position) => position !== index);
  }
</script>

<div class="generator">
  <div class="gen-tabs" role="tablist" aria-label="Document type">
    {#each MODES as item}
      <button
        type="button"
        role="tab"
        class:active={mode === item.id}
        aria-selected={mode === item.id}
        disabled={!!busy}
        onclick={() => { mode = item.id; status = ""; error = ""; }}
      >{item.label}</button>
    {/each}
  </div>

  <div class="gen-scroll">
    {#if isDocument}
      <div class="gen-grid">
        <label class="gen-field">From
          <input bind:value={fromName} />
          <textarea rows="3" bind:value={fromLines}></textarea>
        </label>
        <label class="gen-field">To
          <input bind:value={toName} />
          <textarea rows="3" bind:value={toLines}></textarea>
        </label>
      </div>
      <div class="gen-grid four">
        <label class="gen-field">Number <input bind:value={number} /></label>
        <label class="gen-field">Date <input type="date" bind:value={dateISO} /></label>
        <label class="gen-field">Due <input type="date" bind:value={dueISO} /></label>
        <label class="gen-field">Currency <input bind:value={currency} maxlength="3" /></label>
      </div>

      {#if mode !== "resume"}
        <div class="gen-items">
          <div class="gen-items-head"><span>Description</span><span>Qty</span><span>Rate</span><span></span></div>
          {#each items as item, index}
            <div class="gen-item">
              <input bind:value={item.description} aria-label={`Item ${index + 1} description`} />
              <input type="number" min="0" step="0.01" bind:value={item.quantity} aria-label={`Item ${index + 1} quantity`} />
              <input type="number" min="0" step="0.01" bind:value={item.rate} aria-label={`Item ${index + 1} rate`} />
              <button type="button" aria-label={`Remove item ${index + 1}`} onclick={() => removeItem(index)}>×</button>
            </div>
          {/each}
          <button type="button" class="linkbtn" onclick={addItem}>Add line</button>
        </div>
        <div class="gen-grid three">
          <label class="gen-field">Discount % <input type="number" min="0" max="100" bind:value={discount} /></label>
          <label class="gen-field">Tax % <input type="number" min="0" max="100" bind:value={taxRate} /></label>
          <label class="gen-field">Currency symbol <input bind:value={currency} maxlength="3" /></label>
        </div>
        <label class="gen-field">Notes <textarea rows="3" bind:value={notes}></textarea></label>
      {:else}
        <div class="gen-grid three">
          <label class="gen-field">Name <input bind:value={resumeName} /></label>
          <label class="gen-field">Role <input bind:value={resumeRole} /></label>
          <label class="gen-field">Email <input type="email" bind:value={resumeEmail} /></label>
        </div>
        <div class="gen-grid three">
          <label class="gen-field">Phone <input bind:value={resumePhone} /></label>
          <label class="gen-field">Location <input bind:value={resumeLocation} /></label>
        </div>
        <label class="gen-field">Summary <textarea rows="3" bind:value={resumeSummary}></textarea></label>
        <p class="gen-section">Experience</p>
        {#each experience as job, index}
          <div class="gen-experience">
            <div class="gen-grid three">
              <label class="gen-field">Role <input bind:value={job.role} /></label>
              <label class="gen-field">Company <input bind:value={job.company} /></label>
              <label class="gen-field">Period <input bind:value={job.period} /></label>
            </div>
            <label class="gen-field">Details <textarea rows="2" bind:value={job.details}></textarea></label>
            <button type="button" class="linkbtn" onclick={() => removeExperience(index)}>Remove role</button>
          </div>
        {/each}
        <button type="button" class="linkbtn" onclick={addExperience}>Add role</button>
      {/if}

      <div class="gen-actions">
        <button type="button" class="btn-primary" onclick={generateDocument} disabled={!!busy}>
          {busy === "generate" ? "Generating…" : "Generate PDF"}
        </button>
      </div>
    {:else if mode === "qr"}
      <label class="gen-field">Text or URL
        <textarea rows="4" bind:value={qrText} placeholder="https://example.com"></textarea>
      </label>
      <div class="gen-grid three">
        <label class="gen-field">Size <input type="number" min="128" max="2048" step="64" bind:value={qrSize} /></label>
        <label class="gen-field">Format
          <select bind:value={qrFormat}>
            <option value="png">PNG</option>
            <option value="svg">SVG</option>
          </select>
        </label>
      </div>
      <div class="gen-actions">
        <button type="button" class="btn-primary" onclick={generateQr} disabled={!!busy}>
          {busy === "qr" ? "Generating…" : "Generate QR code"}
        </button>
      </div>
    {:else}
      <div class="gen-grid three">
        <label class="gen-field">Name <input bind:value={cardName} /></label>
        <label class="gen-field">Organization <input bind:value={cardOrg} /></label>
        <label class="gen-field">Title <input bind:value={cardTitle} /></label>
      </div>
      <div class="gen-grid three">
        <label class="gen-field">Email <input type="email" bind:value={cardEmail} /></label>
        <label class="gen-field">Phone <input bind:value={cardPhone} /></label>
        <label class="gen-field">Website <input bind:value={cardWebsite} /></label>
      </div>
      <label class="gen-field">Note <textarea rows="2" bind:value={cardNote}></textarea></label>
      <div class="gen-grid three">
        <label class="gen-field">Size <input type="number" min="128" max="2048" step="64" bind:value={qrSize} /></label>
        <label class="gen-field">Format
          <select bind:value={qrFormat}>
            <option value="png">PNG</option>
            <option value="svg">SVG</option>
          </select>
        </label>
      </div>
      <div class="gen-actions">
        <button type="button" class="btn-primary" onclick={generateQr} disabled={!!busy}>
          {busy === "qr" ? "Generating…" : "Generate contact QR"}
        </button>
      </div>
    {/if}
    {#if status}<p class="gen-status" role="status" aria-live="polite">{status}</p>{/if}
    {#if error}<p class="gen-error" role="alert">{error}</p>{/if}
  </div>
</div>

<style>
  .generator { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--bg-canvas); }
  .gen-tabs { display: flex; gap: 2px; flex: none; padding: 8px 16px 0; border-bottom: 1px solid var(--border-subtle); background: var(--bg-surface); }
  .gen-tabs button {
    height: 34px;
    padding: 0 12px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .gen-tabs button:hover { color: var(--text-primary); }
  .gen-tabs button.active { border-bottom-color: var(--action-primary); color: var(--text-primary); font-weight: 600; }
  .gen-tabs button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .gen-scroll { flex: 1; min-height: 0; overflow: auto; padding: 16px 18px 24px; }
  .gen-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; }
  .gen-grid.three { grid-template-columns: repeat(3, 1fr); }
  .gen-grid.four { grid-template-columns: repeat(4, 1fr); }
  .gen-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; color: var(--text-secondary); font-size: 11px; }
  .gen-field input, .gen-field textarea, .gen-field select {
    width: 100%;
    padding: 6px 8px;
    border: 1px solid var(--control-border);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
  }
  .gen-field textarea { resize: vertical; }
  .gen-field input:focus-visible, .gen-field textarea:focus-visible, .gen-field select:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .gen-items { margin: 8px 0 12px; }
  .gen-items-head, .gen-item { display: grid; grid-template-columns: 1fr 72px 92px 30px; gap: 6px; align-items: center; }
  .gen-items-head { margin-bottom: 4px; color: var(--text-secondary); font-size: 11px; }
  .gen-item { margin-bottom: 6px; }
  .gen-item input {
    height: 30px;
    padding: 0 7px;
    border: 1px solid var(--control-border);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
  }
  .gen-item button {
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 16px;
    cursor: pointer;
  }
  .gen-item button:hover { background: var(--bg-subtle); color: var(--text-primary); }
  .gen-section { margin: 14px 0 6px; color: var(--text-secondary); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; }
  .gen-experience { padding: 10px; margin-bottom: 8px; border: 1px solid var(--border-subtle); border-radius: 6px; background: var(--bg-surface); }
  .gen-actions { display: flex; gap: 8px; margin-top: 14px; }
  .gen-status { margin: 12px 0 0; color: var(--text-secondary); font-size: 12px; }
  .gen-error { margin: 12px 0 0; color: #b42318; font-size: 12px; }
  :global([data-theme="dark"]) .gen-error { color: #ffb4ab; }
  @media (max-width: 720px) {
    .gen-grid, .gen-grid.three, .gen-grid.four { grid-template-columns: 1fr; }
  }
</style>
