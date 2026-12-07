//! Markdown (docs/REDESIGN.md 9.4): the preview, a standalone HTML page, and Typst markup
//! for the PDF. Raw HTML in the source is shown as text, never run.

use pulldown_cmark::{Alignment, CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};

fn options() -> Options {
    Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS | Options::ENABLE_FOOTNOTES
}

fn remote(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http:") || lower.starts_with("https:") || lower.starts_with("//")
}

/// Links and images that would run script when opened (javascript:, vbscript:, data:).
fn scripted(url: &str) -> bool {
    let lower: String = url.trim().chars().filter(|c| !c.is_whitespace()).collect::<String>().to_ascii_lowercase();
    ["javascript:", "vbscript:", "data:"].iter().any(|scheme| lower.starts_with(scheme))
}

/// The source's events with raw HTML turned into text. With `local_images`, images that
/// point at the web become their description, so the preview loads nothing from outside.
fn events(text: &str, local_images: bool) -> Vec<Event<'_>> {
    let mut out = Vec::new();
    let mut skipping = 0usize;
    for event in Parser::new_ext(text, options()) {
        match event {
            Event::Html(html) | Event::InlineHtml(html) => out.push(Event::Text(html)),
            Event::Start(Tag::Link { link_type, dest_url, title, id }) if scripted(&dest_url) => {
                out.push(Event::Start(Tag::Link { link_type, dest_url: "#".into(), title, id }));
            }
            Event::Start(Tag::Image { ref dest_url, .. }) if local_images && (remote(dest_url) || skipping > 0) => {
                skipping += 1;
                out.push(Event::Text("[image: ".into()));
            }
            Event::End(TagEnd::Image) if skipping > 0 => {
                skipping -= 1;
                out.push(Event::Text("]".into()));
            }
            other => out.push(other),
        }
    }
    out
}

/// HTML for the preview pane: the body only, with images from the web left out.
pub fn html_fragment(text: &str) -> String {
    let mut out = String::new();
    pulldown_cmark::html::push_html(&mut out, events(text, true).into_iter());
    out
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// A standalone HTML page with a light stylesheet, for Convert to HTML.
pub fn html_page(text: &str, title: &str) -> String {
    let mut body = String::new();
    pulldown_cmark::html::push_html(&mut body, events(text, false).into_iter());
    format!(
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>{}</title>\n<style>\nbody {{ max-width: 46rem; margin: 2.5rem auto; padding: 0 1.25rem; font: 16px/1.6 -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif; color: #1c1c1e; }}\npre, code {{ font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.9em; }}\npre {{ padding: 0.8rem 1rem; overflow: auto; background: #f4f4f6; border-radius: 6px; }}\ntable {{ border-collapse: collapse; }}\nth, td {{ padding: 0.3rem 0.7rem; border: 1px solid #d8d8dd; text-align: left; }}\nblockquote {{ margin: 0; padding-left: 1rem; border-left: 3px solid #d8d8dd; color: #555; }}\nimg {{ max-width: 100%; }}\n</style>\n</head>\n<body>\n{}</body>\n</html>\n",
        escape_html(title),
        body
    )
}

/// Text as Typst markup: every ASCII sign escaped, so nothing in it is read as markup.
fn typst_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch.is_ascii_punctuation() {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// A Typst string literal.
fn typst_string(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

/// Markdown as Typst markup for the PDF template. Lists, quotes and tables use Typst's
/// functions with content blocks, so paragraphs inside them need no indentation rules.
pub fn typst(text: &str) -> String {
    let mut out = String::new();
    let mut code: Option<(String, String)> = None;
    let mut image_depth = 0usize;
    let mut in_head = false;
    for event in events(text, false) {
        if let Some((_, body)) = code.as_mut() {
            match event {
                Event::Text(value) => body.push_str(&value),
                Event::End(TagEnd::CodeBlock) => {
                    let (lang, body) = code.take().unwrap_or_default();
                    let lang = if lang.is_empty() { String::new() } else { format!("lang: {}, ", typst_string(&lang)) };
                    out.push_str(&format!("#raw(block: true, {lang}{})\n\n", typst_string(body.trim_end_matches('\n'))));
                }
                _ => {}
            }
            continue;
        }
        match event {
            Event::Start(tag) => match tag {
                Tag::Paragraph => {}
                Tag::Heading { level, .. } => {
                    let depth = match level {
                        HeadingLevel::H1 => 1,
                        HeadingLevel::H2 => 2,
                        HeadingLevel::H3 => 3,
                        HeadingLevel::H4 => 4,
                        HeadingLevel::H5 => 5,
                        HeadingLevel::H6 => 6,
                    };
                    out.push_str(&format!("{} ", "=".repeat(depth)));
                }
                Tag::BlockQuote(_) => out.push_str("#quote(block: true)["),
                Tag::CodeBlock(kind) => {
                    let lang = match kind {
                        CodeBlockKind::Fenced(lang) => lang.split_whitespace().next().unwrap_or("").to_string(),
                        CodeBlockKind::Indented => String::new(),
                    };
                    code = Some((lang, String::new()));
                }
                Tag::List(start) => {
                    // A list inside an item starts on its own line.
                    if !(out.is_empty() || out.ends_with('[') || out.ends_with('\n')) {
                        out.push('\n');
                    }
                    match start {
                        Some(start) => out.push_str(&format!("#enum(start: {start}, ")),
                        None => out.push_str("#list("),
                    }
                }
                Tag::Item => out.push('['),
                Tag::Emphasis => out.push_str("#emph["),
                Tag::Strong => out.push_str("#strong["),
                Tag::Strikethrough => out.push_str("#strike["),
                Tag::Link { dest_url, .. } => out.push_str(&format!("#link({})[", typst_string(&dest_url))),
                Tag::Image { .. } => {
                    image_depth += 1;
                    out.push_str("#emph[");
                }
                Tag::Table(alignments) => {
                    let align: Vec<&str> = alignments
                        .iter()
                        .map(|alignment| match alignment {
                            Alignment::Right => "right",
                            Alignment::Center => "center",
                            _ => "left",
                        })
                        .collect();
                    out.push_str(&format!("#table(columns: {}, align: ({},), ", align.len().max(1), align.join(", ")));
                }
                Tag::TableHead => in_head = true,
                Tag::TableRow => {}
                Tag::TableCell => out.push_str(if in_head { "[#strong[" } else { "[" }),
                _ => {}
            },
            Event::End(tag) => match tag {
                TagEnd::Paragraph => out.push_str("\n\n"),
                TagEnd::Heading(_) => out.push_str("\n\n"),
                TagEnd::BlockQuote(_) => out.push_str("]\n\n"),
                TagEnd::List(_) => out.push_str(")\n\n"),
                TagEnd::Item => {
                    while out.ends_with('\n') {
                        out.pop();
                    }
                    out.push_str("], ");
                }
                TagEnd::Emphasis | TagEnd::Strong | TagEnd::Strikethrough | TagEnd::Link => out.push(']'),
                TagEnd::Image => {
                    image_depth = image_depth.saturating_sub(1);
                    out.push(']');
                }
                TagEnd::TableHead => in_head = false,
                TagEnd::TableCell => out.push_str(if in_head { "]], " } else { "], " }),
                TagEnd::Table => out.push_str(")\n\n"),
                _ => {}
            },
            Event::Text(value) => out.push_str(&typst_text(&value)),
            Event::Code(value) => out.push_str(&format!("#raw({})", typst_string(&value))),
            Event::SoftBreak => out.push(' '),
            Event::HardBreak => out.push_str("\\\n"),
            Event::Rule => out.push_str("#line(length: 100%)\n\n"),
            Event::TaskListMarker(done) => out.push_str(if done { "☑ " } else { "☐ " }),
            _ => {}
        }
    }
    let _ = image_depth;
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_shows_html_as_text_and_skips_web_images() {
        let html = html_fragment("# Hi\n\n<script>alert(1)</script>\n\n![logo](https://x.test/a.png) ![local](a.png)");
        assert!(html.contains("<h1>Hi</h1>"));
        assert!(html.contains("&lt;script&gt;"));
        assert!(!html.contains("https://x.test"));
        assert!(!html_fragment("[x](javascript:alert(1))").contains("javascript"));
        assert!(html.contains("[image: logo]"));
        assert!(html.contains("src=\"a.png\""));
        assert!(html_page("x", "A & B").contains("<title>A &amp; B</title>"));
    }

    #[test]
    fn typst_markup() {
        let markup = typst("# Title #1\n\nSome *em* and **strong** with `co\"de` and [a link](https://e.x).\n\n- one\n- two\n  1. nested\n\n> quoted\n\n```rust\nfn x() {}\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n");
        assert!(markup.starts_with("= Title \\#1\n\n"), "{markup}");
        assert!(markup.contains("#emph[em]"));
        assert!(markup.contains("#strong[strong]"));
        assert!(markup.contains("#raw(\"co\\\"de\")"));
        assert!(markup.contains("#link(\"https://e.x\")[a link]"));
        assert!(markup.contains("#list([one], [two\n#enum(start: 1, [nested], )], )"), "{markup}");
        assert!(markup.contains("#quote(block: true)[quoted"));
        assert!(markup.contains("#raw(block: true, lang: \"rust\", \"fn x() {}\")"));
        assert!(markup.contains("#table(columns: 2, align: (left, left,), [#strong[A]], [#strong[B]], [1], [2], )"));
    }
}
