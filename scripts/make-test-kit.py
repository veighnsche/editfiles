#!/usr/bin/env python3
"""Builds the EditFiles manual test kit. All files are generated or copied fixtures."""
from __future__ import annotations

import gzip
import json
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KIT = ROOT / "manual-test-kit"
FIXTURES = ROOT / "fixtures"
FONTS = ROOT / "mockups" / "fonts"
DOCS = ROOT / "scripts" / "test-kit"
FFMPEG = shutil.which("ffmpeg")
MAGICK = shutil.which("magick")
SIPS = shutil.which("sips")


def run(*args: str) -> None:
    print("+", " ".join(args))
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode != 0:
        sys.stderr.write(result.stderr[-2000:])
        raise SystemExit(f"Command failed: {' '.join(args)}")


def try_run(*args: str) -> bool:
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode != 0:
        print("  skipped:", " ".join(args), "->", result.stderr.strip().splitlines()[-1] if result.stderr.strip() else "failed")
        return False
    return True


def zip_bytes(path: Path, entries: dict[str, bytes], stored: list[str] | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            info = zipfile.ZipInfo(name)
            if stored and name in stored:
                info.compress_type = zipfile.ZIP_STORED
            archive.writestr(info, data)


def pptx(path: Path) -> None:
    content_types = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>"""
    rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>"""
    presentation = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
<p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>"""
    pres_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>"""
    slide = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:rPr lang="en-US"/><a:t>EditFiles presentation fixture</a:t></a:r></a:p>
<a:p><a:r><a:rPr lang="en-US"/><a:t>Second slide paragraph for text preview.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>"""
    zip_bytes(
        path,
        {
            "[Content_Types].xml": content_types.encode(),
            "_rels/.rels": rels.encode(),
            "ppt/presentation.xml": presentation.encode(),
            "ppt/_rels/presentation.xml.rels": pres_rels.encode(),
            "ppt/slides/slide1.xml": slide.encode(),
        },
    )


def odf(path: Path, kind: str) -> None:
    mimetype = {
        "odt": "application/vnd.oasis.opendocument.text",
        "odp": "application/vnd.oasis.opendocument.presentation",
        "ods": "application/vnd.oasis.opendocument.spreadsheet",
    }[kind]
    body = {
        "odt": """<office:text><text:h text:outline-level="1">EditFiles ODT fixture</text:h><text:p>First paragraph with café and €.</text:p><text:p>Second paragraph for the text preview.</text:p></office:text>""",
        "odp": """<office:presentation><draw:page draw:name="Slide 1"><draw:frame><draw:text-box><text:p>EditFiles ODP fixture</text:p><text:p>Slide text paragraph.</text:p></draw:text-box></draw:frame></draw:page></office:presentation>""",
        "ods": """<office:spreadsheet><table:table table:name="People"><table:table-row><table:table-cell office:value-type="string"><text:p>Name</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Role</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Projects</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>Avery Morgan</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Designer</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="12"><text:p>12</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>Sam Reed</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Engineer</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="9"><text:p>9</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>""",
    }[kind]
    content = f"""<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" office:version="1.2">
<office:body>{body}</office:body>
</office:document-content>"""
    manifest = """<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
<manifest:file-entry manifest:full-path="/" manifest:media-type="%s"/>
<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>""" % mimetype
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        info = zipfile.ZipInfo("mimetype")
        info.compress_type = zipfile.ZIP_STORED
        archive.writestr(info, mimetype)
        archive.writestr("content.xml", content.encode())
        archive.writestr("META-INF/manifest.xml", manifest.encode())


def epub(path: Path) -> None:
    container = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.xhtml" media-type="application/xhtml+xml"/></rootfiles>
</container>"""
    chapter = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>EditFiles EPUB fixture</title></head>
<body><h1>EditFiles EPUB fixture</h1><p>First paragraph with café and €.</p><p>Second paragraph for the text preview.</p></body></html>"""
    opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EditFiles EPUB fixture</dc:title><dc:identifier id="id">editfiles-fixture</dc:identifier><dc:language>en</dc:language></metadata>
<manifest><item id="c1" href="content.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c1"/></spine>
</package>"""
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        info = zipfile.ZipInfo("mimetype")
        info.compress_type = zipfile.ZIP_STORED
        archive.writestr(info, "application/epub+zip")
        archive.writestr("META-INF/container.xml", container.encode())
        archive.writestr("OEBPS/content.xhtml", chapter.encode())
        archive.writestr("OEBPS/content.opf", opf.encode())


def xls(path: Path) -> None:
    """Writes a minimal valid BIFF8 OLE2 .xls workbook readable by calamine."""
    def biff_record(opcode: int, payload: bytes) -> bytes:
        return struct.pack("<HH", opcode, len(payload)) + payload

    def short_str(text: str) -> bytes:
        encoded = text.encode("latin1")
        return struct.pack("<BB", len(encoded), 0) + encoded

    def sst_str(text: str) -> bytes:
        encoded = text.encode("utf-16le")
        return struct.pack("<HB", len(text), 1) + encoded

    rows = [
        ["Name", "Role", "Projects"],
        ["Avery Morgan", "Designer", 12],
        ["Sam Reed", "Engineer", 9],
    ]
    strings: list[str] = []
    string_index: dict[str, int] = {}
    for row in rows:
        for val in row:
            if isinstance(val, str) and val not in string_index:
                string_index[val] = len(strings)
                strings.append(val)

    sst_payload = bytearray(struct.pack("<II", len(strings), len(strings)))
    for text in strings:
        sst_payload += sst_str(text)
    sst_record = biff_record(0x00FC, bytes(sst_payload))

    ws = bytearray()
    ws += biff_record(0x0809, struct.pack("<HHHHII", 0x0600, 0x0010, 0x0DBB, 0x07CC, 0, 0x0006))
    ws += biff_record(0x0200, struct.pack("<IIHHH", 0, len(rows), 0, 3, 0))
    for r_idx, row in enumerate(rows):
        for c_idx, val in enumerate(row):
            if isinstance(val, (int, float)):
                ws += biff_record(0x0203, struct.pack("<HHHd", r_idx, c_idx, 0, float(val)))
            else:
                ws += biff_record(0x00FD, struct.pack("<HHHI", r_idx, c_idx, 0, string_index[str(val)]))
    ws += biff_record(0x000A, b"")

    bof = biff_record(0x0809, struct.pack("<HHHHII", 0x0600, 0x0005, 0x0DBB, 0x07CC, 0, 0x0006))
    codepage = biff_record(0x0042, struct.pack("<H", 1200))
    name_bytes = short_str("People")
    placeholder = biff_record(0x0085, struct.pack("<IBB", 0, 0, 0) + name_bytes)
    eof = biff_record(0x000A, b"")
    ws_offset = len(bof) + len(codepage) + len(placeholder) + len(sst_record) + len(eof)
    boundsheet = biff_record(0x0085, struct.pack("<IBB", ws_offset, 0, 0) + name_bytes)
    wb_data = bof + codepage + boundsheet + sst_record + eof + bytes(ws)

    stream_len = len(wb_data)
    padded_len = max(4096, ((stream_len + 511) // 512) * 512)
    stream_padded = wb_data + b"\x00" * (padded_len - stream_len)
    num_data_sectors = padded_len // 512

    fat = [0xFFFFFFFF] * 128
    fat[0] = 0xFFFFFFFD
    fat[1] = 0xFFFFFFFE
    for i in range(num_data_sectors):
        sec = 2 + i
        fat[sec] = (sec + 1) if (i + 1 < num_data_sectors) else 0xFFFFFFFE
    fat_sector = struct.pack("<128I", *fat)

    def dir_entry(name: str, obj_type: int, start_sec: int, size: int, child_id: int = 0xFFFFFFFF) -> bytes:
        utf16 = (name + "\x00").encode("utf-16le") if name else b""
        entry = struct.pack(
            "<64sHBBIII16sIQQII",
            utf16.ljust(64, b"\x00"),
            len(utf16),
            obj_type,
            1,
            0xFFFFFFFF,
            0xFFFFFFFF,
            child_id,
            b"\x00" * 16,
            0,
            0,
            0,
            start_sec,
            size,
        )
        return entry.ljust(128, b"\x00")

    dir_sector = (
        dir_entry("Root Entry", 5, 0xFFFFFFFE, 0, child_id=1)
        + dir_entry("Workbook", 2, 2, padded_len)
        + dir_entry("", 0, 0, 0)
        + dir_entry("", 0, 0, 0)
    )
    header = bytearray(512)
    header[0:8] = b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1"
    struct.pack_into("<HHHHHH", header, 24, 0x003E, 0x0003, 0xFFFE, 0x0009, 0x0006, 0)
    struct.pack_into("<IIIIIIIII", header, 44, 1, 1, 0, 0x1000, 0xFFFFFFFE, 0, 0xFFFFFFFE, 0, 0)
    for i in range(1, 109):
        struct.pack_into("<I", header, 76 + i * 4, 0xFFFFFFFF)
    path.write_bytes(bytes(header) + fat_sector + dir_sector + stream_padded)


def main() -> None:
    if not FFMPEG or not MAGICK:
        raise SystemExit("ffmpeg and magick are required")
    if KIT.exists():
        shutil.rmtree(KIT)
    for folder in ["documents", "tables", "images", "audio", "video", "archives", "text", "fonts"]:
        (KIT / folder).mkdir(parents=True, exist_ok=True)

    # Documents
    for name in ["sample-3-page.pdf", "sample.docx", "sample.rtf"]:
        shutil.copy2(FIXTURES / name, KIT / "documents" / name)
    shutil.copy2(FIXTURES / "sample-3-page.pdf", KIT / "documents" / "sample-merge.pdf")
    pptx(KIT / "documents" / "sample.pptx")
    odf(KIT / "documents" / "sample.odt", "odt")
    odf(KIT / "documents" / "sample.odp", "odp")
    epub(KIT / "documents" / "sample.epub")
    (KIT / "documents" / "sample.txt").write_text("EditFiles plain text fixture\n\nA second line with café and €.\n")
    shutil.copy2(FIXTURES / "sample.md", KIT / "documents" / "sample.md")

    # Tables
    shutil.copy2(FIXTURES / "sample.csv", KIT / "tables" / "people.csv")
    (KIT / "tables" / "people.tsv").write_text((FIXTURES / "sample.csv").read_text().replace(",", "\t"))
    shutil.copy2(FIXTURES / "sample.xlsx", KIT / "tables" / "projects.xlsx")
    xls(KIT / "tables" / "projects.xls")
    odf(KIT / "tables" / "projects.ods", "ods")
    rows = ["Name,Role,Projects,Rate,City,Started,Active,Notes"]
    for index in range(200):
        rows.append(f"Person {index + 1},Role {index % 7},{index},{50 + index % 50},City {index % 12},202{index % 6},true,Row {index + 1}")
    (KIT / "tables" / "large-200.csv").write_text("\n".join(rows) + "\n")
    wide = [",".join([f"Column {column + 1}" for column in range(40)])]
    wide.append(",".join([f"Value {column + 1}" for column in range(40)]))
    (KIT / "tables" / "wide-40.csv").write_text("\n".join(wide) + "\n")

    # Images
    source = str(FIXTURES / "sample-image.png")
    shutil.copy2(FIXTURES / "sample-image.png", KIT / "images" / "sample.png")
    for ext, args in {
        "jpg": ["-quality", "86"],
        "webp": ["-quality", "86"],
        "bmp": [],
        "tiff": [],
        "avif": ["-quality", "50"],
        "psd": [],
    }.items():
        try_run(MAGICK, source, *args, str(KIT / "images" / f"sample.{ext}"))
    try_run(MAGICK, source, "-define", "icon:auto-resize=256,128,64,48,32,16", str(KIT / "images" / "sample.ico"))
    with tempfile.TemporaryDirectory() as temp:
        frame1 = Path(temp) / "frame1.png"
        frame2 = Path(temp) / "frame2.png"
        run(MAGICK, source, "-resize", "600x400", str(frame1))
        run(MAGICK, source, "-resize", "600x400", "-modulate", "100,100,130", str(frame2))
        run(MAGICK, "-delay", "80", str(frame1), str(frame2), "-loop", "0", str(KIT / "images" / "sample.gif"))
    run(
        MAGICK,
        "-size", "800x600", "xc:none",
        "-fill", "#2f74bdcc", "-draw", "roundrectangle 80,100 420,360 36,36",
        "-fill", "#e8a23acc", "-draw", "circle 570,250 570,110",
        str(KIT / "images" / "transparent.png"),
    )
    shutil.copy2(FIXTURES / "sample.svg", KIT / "images" / "sample.svg")
    if SIPS:
        try_run(SIPS, "-s", "format", "heic", source, "--out", str(KIT / "images" / "sample.heic"))

    # Audio
    audio = KIT / "audio"
    wav = audio / "tone-8s.wav"
    run(
        FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "sine=frequency=220:duration=8",
        "-f", "lavfi", "-i", "sine=frequency=330:duration=8",
        "-filter_complex", "[0:a][1:a]amix=inputs=2:duration=longest,volume=0.12,afade=t=in:st=0:d=0.8,afade=t=out:st=7.2:d=0.8",
        "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", str(wav),
    )
    for name, args in {
        "tone-8s.mp3": ["-c:a", "libmp3lame", "-q:a", "3"],
        "tone-8s.m4a": ["-c:a", "aac", "-b:a", "160k"],
        "tone-8s.aac": ["-c:a", "aac", "-b:a", "160k", "-f", "adts"],
        "tone-8s.ogg": ["-c:a", "libopus", "-b:a", "96k", "-f", "ogg"],
        "tone-8s.opus": ["-c:a", "libopus", "-b:a", "96k"],
        "tone-8s.flac": ["-c:a", "flac"],
        "tone-8s.aiff": ["-c:a", "pcm_s16be"],
        "tone-8s.wma": ["-c:a", "wmav2", "-b:a", "128k"],
    }.items():
        try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-i", str(wav), *args, str(audio / name))

    # Video
    video = KIT / "video"
    source_video = str(FIXTURES / "sample-video.mp4")
    base = video / "sample-10s.mp4"
    run(
        FFMPEG, "-y", "-hide_banner", "-loglevel", "error",
        "-stream_loop", "9", "-i", source_video, "-t", "10",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", str(base),
    )
    run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c", "copy", str(video / "sample.mov"))
    run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c", "copy", str(video / "sample.m4v"))
    run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c", "copy", str(video / "sample.mkv"))
    try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "36", "-c:a", "libopus", "-b:a", "96k", str(video / "sample.webm"))
    try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c:v", "mpeg4", "-q:v", "5", "-c:a", "libmp3lame", "-q:a", "4", str(video / "sample.avi"))
    try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c:v", "wmv2", "-b:v", "2M", "-c:a", "wmav2", "-b:a", "128k", str(video / "sample.wmv"))
    try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c:v", "flv1", "-b:v", "2M", "-c:a", "libmp3lame", "-q:a", "4", str(video / "sample.flv"))
    try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c:v", "mpeg2video", "-q:v", "3", "-c:a", "mp2", "-b:a", "192k", "-ar", "44100", "-ac", "2", "-f", "mpeg", str(video / "sample.mpeg"))
    try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-c:v", "libx265", "-preset", "ultrafast", "-crf", "30", "-tag:v", "hvc1", "-c:a", "aac", str(video / "sample-h265.mp4"))
    run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "5", "-i", str(base), "-an", "-c:v", "copy", str(video / "noaudio.mp4"))
    try_run(FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-display_rotation", "90", "-i", str(base), "-c", "copy", str(video / "rotated-90.mp4"))
    run(
        FFMPEG, "-y", "-hide_banner", "-loglevel", "error", "-t", "4", "-i", str(base),
        "-vf", "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", str(video / "vertical-9x16.mp4"),
    )

    # Archives
    archives = KIT / "archives"
    shutil.copy2(FIXTURES / "sample.zip", archives / "sample.zip")
    shutil.copy2(FIXTURES / "sample.7z", archives / "sample.7z")
    shutil.copy2(FIXTURES / "sample-v4.rar", archives / "sample-v4.rar")
    shutil.copy2(FIXTURES / "sample-v5.rar", archives / "sample-v5.rar")
    with zipfile.ZipFile(archives / "nested.zip", "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("docs/readme.txt", "Nested archive fixture.\n")
        archive.writestr("images/sample.png", (FIXTURES / "sample-image.png").read_bytes())
        archive.writestr("data/values.csv", (FIXTURES / "sample.csv").read_text())
    staging = Path(tempfile.mkdtemp(prefix="editfiles-archive-"))
    (staging / "docs").mkdir()
    (staging / "docs" / "readme.txt").write_text("Archive fixture.\n")
    (staging / "data").mkdir()
    (staging / "data" / "values.csv").write_text((FIXTURES / "sample.csv").read_text())
    with tarfile.open(archives / "sample.tar", "w") as archive:
        archive.add(staging / "docs", arcname="docs")
        archive.add(staging / "data", arcname="data")
    with tarfile.open(archives / "sample.tgz", "w:gz") as archive:
        archive.add(staging / "docs", arcname="docs")
        archive.add(staging / "data", arcname="data")
    shutil.rmtree(staging)
    with gzip.open(archives / "sample.gz", "wb") as output:
        output.write((FIXTURES / "sample.md").read_bytes())

    # Text
    text = KIT / "text"
    (text / "notes.txt").write_text("EditFiles notes fixture\n\nLine three.\nLine four.\n")
    (text / "unicode.txt").write_text("Café — naïve — € — 日本語 — emoji: 🗂️\n")
    (text / "large.txt").write_text("\n".join(f"Line {index + 1}: the quick brown fox jumps over the lazy dog." for index in range(1200)))
    shutil.copy2(FIXTURES / "sample.md", text / "sample.md")
    (text / "data.json").write_text(json.dumps({"name": "EditFiles", "files": 57, "offline": True}, indent=2) + "\n")
    (text / "config.yaml").write_text("name: EditFiles\noffline: true\nformats:\n  - pdf\n  - docx\n  - mp4\n")
    (text / "feed.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<files><file type="pdf">sample.pdf</file><file type="csv">people.csv</file></files>\n')
    (text / "index.html").write_text("<!doctype html><html><head><title>EditFiles fixture</title></head><body><h1>Offline fixture</h1></body></html>\n")
    (text / "style.css").write_text(":root { --paper: #f5f2ec; --ink: #1c1c1e; }\nbody { background: var(--paper); color: var(--ink); }\n")
    (text / "script.js").write_text("const files = ['pdf', 'csv', 'mp4'];\nconsole.log(files.join(', '));\n")
    (text / "app.ts").write_text("type FileKind = 'pdf' | 'image' | 'media';\nconst kind: FileKind = 'media';\n")
    (text / "script.py").write_text("files = ['pdf', 'csv', 'mp4']\nprint(', '.join(files))\n")
    (text / "lib.rs").write_text("pub fn offline() -> bool { true }\n")
    (text / "query.sql").write_text("select name, size from files where offline = 1 order by name;\n")

    # Fonts
    for name in ["source-sans-3-400.woff2", "source-sans-3-500.woff2", "source-serif-4-400.woff2"]:
        shutil.copy2(FONTS / name, KIT / "fonts" / name)

    # Docs and launcher
    shutil.copy2(DOCS / "README.md", KIT / "README.md")
    shutil.copy2(DOCS / "CHECKLIST.md", KIT / "CHECKLIST.md")
    launcher = KIT / "Launch EditFiles.command"
    launcher.write_text(
        """#!/bin/zsh
set -e
KIT="$(cd "$(dirname "$0")" && pwd)"
APP="$KIT/../apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
if [ ! -d "$APP" ]; then
  APP="/Applications/EditFiles.app"
fi
if [ ! -d "$APP" ]; then
  echo "EditFiles.app was not found. Build it, or copy it to /Applications."
  read -r "?Press return to close."
  exit 1
fi
open -a "$APP"
open "$KIT"
""")
    launcher.chmod(0o755)

    # Summary
    total = sum(1 for path in KIT.rglob("*") if path.is_file())
    size = sum(path.stat().st_size for path in KIT.rglob("*") if path.is_file())
    print(f"\nKit: {KIT}")
    print(f"{total} files, {size / 1024 / 1024:.1f} MiB")
    for folder in ["documents", "tables", "images", "audio", "video", "archives", "text", "fonts"]:
        count = sum(1 for path in (KIT / folder).rglob("*") if path.is_file())
        print(f"  {folder:12} {count} files")


if __name__ == "__main__":
    main()
