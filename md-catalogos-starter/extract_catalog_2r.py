#!/usr/bin/env python3
"""
MD Catálogos 2R — Extractor de PDFs MD Suite MCL (sin dependencias pip)
=====================================================================
Extrae catálogos de refacciones 2R generados por MD Suite MCL (PDF bilingüe
horizontal con portada azul, diagrama izquierdo en JPEG embebido y tabla
derecha No. | Código | Descripción (EN / ES) | Cant. | Notas).

Requisitos del sistema:
  - Python 3.9+
  - ImageMagick (`convert`) con soporte WebP (para convertir los diagramas
    embebidos y generar la portada WebP).

Uso individual:
  python3 md-catalogos-starter/extract_catalog_2r.py \\
    --pdf "ruta/al/Avenger-150_Street_BSIV__2023_08__ES.pdf" \\
    --out public/catalog-data

Uso en lote (los ~40 PDFs descargados de Google Drive):
  python3 md-catalogos-starter/extract_catalog_2r.py \\
    --batch "ruta/carpeta_pdfs_2r" \\
    --out public/catalog-data

Opciones útiles:
  --id             ID único del catálogo (si se omite, se infiere del nombre)
  --name           Nombre visible del catálogo
  --model-family   Familia de modelo (ej. Avenger, Pulsar, Boxer, Discover)
  --version        Versión o variante (ej. 150 Street BSIV)
  --year           Año o revisión (ej. 2023 o 2023-08)
  --keep-existing  Conserva los demás catálogos ya presentes en catalog_index.json
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import re
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path
from typing import Any


def slugify(text: str) -> str:
    s = text.lower().strip()
    s = re.sub(r"[áàäâ]", "a", s)
    s = re.sub(r"[éèëê]", "e", s)
    s = re.sub(r"[íìïî]", "i", s)
    s = re.sub(r"[óòöô]", "o", s)
    s = re.sub(r"[úùüû]", "u", s)
    s = re.sub(r"[ñ]", "n", s)
    s = re.sub(r"[^a-z0-9]+", "_", s)
    return re.sub(r"_+", "_", s).strip("_")


def infer_meta_from_filename(pdf_path: Path, cover_title: str) -> dict[str, str]:
    stem = pdf_path.stem
    # Quitar hash tipo _047e0e70 agregado al subir archivos
    stem_clean = re.sub(r"_[0-9a-f]{8}$", "", stem, flags=re.I)
    # Quitar sufijo __ES / _ES
    stem_clean = re.sub(r"_+ES$", "", stem_clean, flags=re.I)

    # Extraer fecha / año tipo __2023_08 o (2023 08) o _2022
    year = ""
    revision = ""
    m_ym = re.search(r"(?:__|\(|_|\s)(20\d{2})[_ -](\d{2})\)?", stem_clean)
    if m_ym:
        year = m_ym.group(1)
        revision = f"{m_ym.group(1)}-{m_ym.group(2)}"
    else:
        m_y = re.search(r"(?:__|\(|_|\s)(20\d{2})\)?", stem_clean)
        if m_y:
            year = m_y.group(1)
            revision = m_y.group(1)

    display = cover_title.strip()
    if not display:
        display = re.sub(r"__+", " ", stem_clean)
        display = display.replace("_", " ").replace("-", " ")
        display = re.sub(r"\s+", " ", display).strip()

    # Familia de modelo = primera palabra significativa (Avenger, Pulsar, Boxer, Platina, Dominar, Discover, etc.)
    parts = display.split()
    model_family = parts[0] if parts else "Otros"
    version = " ".join(parts[1:]).strip() if len(parts) > 1 else ""

    base_id = slugify(display)
    if revision:
        cat_id = f"{base_id}_{slugify(revision)}"
    else:
        cat_id = base_id or slugify(stem_clean)

    name = f"{display} ({revision})" if revision and revision not in display and year not in display else display

    return {
        "id": cat_id,
        "name": name,
        "displayTitle": display,
        "modelFamily": model_family,
        "version": version,
        "year": year,
        "revision": revision,
    }


def unescape_pdf_str(raw: str) -> str:
    out = bytearray()
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch == "\\" and i + 1 < n:
            nxt = raw[i + 1]
            if nxt in "01234567":
                j = i + 1
                while j < n and j < i + 4 and raw[j] in "01234567":
                    j += 1
                out.append(int(raw[i + 1 : j], 8) & 0xFF)
                i = j
                continue
            elif nxt == "n":
                out.append(10)
            elif nxt == "r":
                out.append(13)
            elif nxt == "t":
                out.append(9)
            elif nxt == "b":
                out.append(8)
            elif nxt == "f":
                out.append(12)
            elif nxt in "\r\n":
                i += 2
                continue
            else:
                out.append(ord(nxt) & 0xFF)
            i += 2
        else:
            out.append(ord(ch) & 0xFF)
            i += 1
    return out.decode("cp1252", errors="replace").strip()


def parse_pdf_objects(data: bytes) -> dict[int, bytes]:
    objs: dict[int, bytes] = {}
    for m in re.finditer(rb"(\d+)\s+0\s+obj\b(.*?)endobj", data, re.S):
        objs[int(m.group(1))] = m.group(2)
    return objs


def get_object_stream(objs: dict[int, bytes], oid: int) -> tuple[bytes, bytes]:
    body = objs[oid]
    m = re.search(rb"stream\r?\n(.*?)\r?\n?endstream", body, re.S)
    if not m:
        return body, b""
    hdr = body[: m.start()]
    raw = m.group(1)
    if b"/FlateDecode" in hdr:
        try:
            return hdr, zlib.decompress(raw)
        except zlib.error:
            return hdr, raw
    return hdr, raw


def extract_page_objects(objs: dict[int, bytes]) -> list[bytes]:
    # Respeta el orden de /Kids en el nodo /Pages raíz si existe
    page_oids: list[int] = []
    for oid, body in objs.items():
        if re.search(rb"/Type\s*/Pages\b", body) and b"/Parent" not in body:
            km = re.search(rb"/Kids\s*\[([^\]]+)\]", body)
            if km:
                for ref in re.findall(rb"(\d+)\s+0\s+R", km.group(1)):
                    ref_id = int(ref)
                    ref_body = objs.get(ref_id, b"")
                    if re.search(rb"/Type\s*/Page\b(?!s)", ref_body):
                        page_oids.append(ref_id)
    if not page_oids:
        for oid, body in sorted(objs.items()):
            if re.search(rb"/Type\s*/Page\b(?!s)", body):
                page_oids.append(oid)
    return [objs[oid] for oid in page_oids]


def get_page_stream_text(objs: dict[int, bytes], page_body: bytes) -> str:
    cids: list[int] = []
    cm = re.search(rb"/Contents\s*(\d+)\s+0\s+R", page_body)
    if cm:
        cids = [int(cm.group(1))]
    else:
        cm2 = re.search(rb"/Contents\s*\[([^\]]+)\]", page_body)
        if cm2:
            cids = [int(x) for x in re.findall(rb"(\d+)\s+0\s+R", cm2.group(1))]
    chunks: list[str] = []
    for cid in cids:
        _, raw = get_object_stream(objs, cid)
        chunks.append(raw.decode("latin1", errors="replace"))
    return "\n".join(chunks)


def extract_tm_texts(stream: str) -> list[tuple[float, float, str]]:
    items: list[tuple[float, float, str]] = []
    for m in re.finditer(
        r"1\s+0\s+0\s+1\s+([0-9.]+)\s+([0-9.]+)\s+Tm\s*\n\(((?:\\.|[^\\)])*)\)\s*Tj",
        stream,
    ):
        x = float(m.group(1))
        y = float(m.group(2))
        txt = unescape_pdf_str(m.group(3))
        if txt:
            items.append((x, y, txt))
    return items


def extract_cover_title(stream: str) -> str:
    m = re.search(r"\[\s*\(((?:\\.|[^\\)])*)\)\s*\]\s*TJ", stream)
    if m:
        return unescape_pdf_str(m.group(1)).strip()
    m2 = re.search(r"\(((?:\\.|[^\\)])*)\)\s*Tj", stream)
    if m2:
        return unescape_pdf_str(m2.group(1)).strip()
    return ""


def parse_plate_page_items(items: list[tuple[float, float, str]]) -> dict[str, Any] | None:
    plate_no = ""
    title_en = ""
    title_es = ""
    table_items: list[tuple[float, float, str]] = []

    for x, y, txt in items:
        if y >= 540:
            if txt.upper().startswith("LÁMINA") or txt.upper().startswith("LAMINA"):
                m = re.search(r"(\d+[A-Z]?)", txt, flags=re.I)
                if m:
                    plate_no = m.group(1)
            elif txt == "MD SUITE MCL" or txt == "ES":
                continue
            elif y >= 558 and x >= 470:
                title_en = (title_en + " " + txt).strip()
            elif 544 <= y < 558 and x >= 490:
                title_es = (title_es + " " + txt).strip()
        elif 40 < y < 504:
            if txt in ("No.", "Código", "Codigo", "Descripción (EN / ES)", "Cant.", "Notas", "ES"):
                continue
            table_items.append((x, y, txt))

    if not plate_no:
        return None

    # Detectar anclas de fila por la columna Código (450 <= x < 515)
    code_anchors = sorted(
        [(x, y, txt) for x, y, txt in table_items if 450 <= x < 515],
        key=lambda t: -t[1],
    )
    if not code_anchors:
        return {
            "plateNo": plate_no,
            "titleEn": title_en,
            "titleEs": title_es or title_en,
            "rows": [],
        }

    # Agrupar elementos por la fila más cercana en Y (tolerancia ±18 pt)
    buckets: list[list[tuple[float, float, str]]] = [[] for _ in code_anchors]
    for it in table_items:
        x, y, txt = it
        best_i = min(range(len(code_anchors)), key=lambda i: abs(code_anchors[i][1] - y))
        if abs(code_anchors[best_i][1] - y) <= 20.0:
            buckets[best_i].append(it)

    rows: list[dict[str, str]] = []
    for idx, anchor in enumerate(code_anchors):
        row_y = anchor[1]
        code = anchor[2].strip()
        fig_no = ""
        desc_en_parts: list[str] = []
        desc_es_parts: list[str] = []
        qty = ""
        notes_parts: list[str] = []

        for x, y, txt in sorted(buckets[idx], key=lambda t: (-t[1], t[0])):
            if 420 <= x < 450:
                fig_no = txt.strip()
            elif 450 <= x < 515:
                continue
            elif 515 <= x < 712:
                if y >= row_y + 1.5:
                    desc_en_parts.append(txt.strip())
                else:
                    desc_es_parts.append(txt.strip())
            elif 712 <= x < 745:
                qty = txt.strip()
            elif x >= 745:
                notes_parts.append(txt.strip())

        if not code:
            continue

        desc_en = " ".join(desc_en_parts).strip()
        desc_es = " ".join(desc_es_parts).strip()
        if not desc_es:
            desc_es = desc_en
        rows.append(
            {
                "figNo": fig_no,
                "code": code.upper().replace(" ", ""),
                "descEn": desc_en,
                "descEs": desc_es,
                "qty": qty or "1",
                "notes": " ".join(notes_parts).strip(),
            }
        )

    return {
        "plateNo": plate_no,
        "titleEn": title_en,
        "titleEs": title_es or title_en,
        "rows": rows,
    }


def extract_xobject_map(page_body: bytes) -> dict[str, int]:
    xm = re.search(rb"/XObject\s*<<([^>]+)>>", page_body)
    if not xm:
        return {}
    mapping: dict[str, int] = {}
    for m in re.finditer(rb"/(I\d+)\s+(\d+)\s+0\s+R", xm.group(1)):
        mapping[m.group(1).decode("ascii")] = int(m.group(2))
    return mapping


def get_image_dimensions(path: Path) -> tuple[int, int]:
    res = subprocess.run(
        ["identify", "-format", "%w %h", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode == 0:
        parts = res.stdout.strip().split()
        if len(parts) == 2:
            return int(parts[0]), int(parts[1])
    return 768, 962


def convert_image_to_webp(src_jpg: Path, dst_webp: Path, quality: int = 86) -> tuple[int, int]:
    dst_webp.parent.mkdir(parents=True, exist_ok=True)
    # Quitar márgenes blancos excesivos sin recortar etiquetas de números
    subprocess.run(
        [
            "convert",
            str(src_jpg),
            "-background",
            "white",
            "-fuzz",
            "4%",
            "-trim",
            "+repage",
            "-bordercolor",
            "white",
            "-border",
            "20x20",
            "-resize",
            "1280x1280>",
            "-quality",
            str(quality),
            "-define",
            "webp:method=5",
            str(dst_webp),
        ],
        check=True,
    )
    return get_image_dimensions(dst_webp)


def generate_cover_webp(
    title: str,
    model_family: str,
    version: str,
    revision: str,
    plate_count: int,
    part_count: int,
    dst_webp: Path,
) -> None:
    dst_webp.parent.mkdir(parents=True, exist_ok=True)
    # Paleta institucional azul MD Suite (vertical 640×860 para tarjetas de portada)
    subtitle_line = version or "Catálogo de Refacciones 2R"
    rev_line = f"REV. {revision}" if revision else "2R · EDICIÓN MD"
    stats_line = f"{plate_count} láminas · {part_count} refacciones"

    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace("'", "\\'").replace('"', '\\"')

    cmd = [
        "convert",
        "-size",
        "640x860",
        "gradient:#091E3A-#0B5ED7",
        # Bandas geométricas decorativas discretas
        "-fill",
        "rgba(0,180,216,0.16)",
        "-draw",
        "circle 560,120 560,340",
        "-fill",
        "rgba(255,255,255,0.06)",
        "-draw",
        "roundrectangle 38,38 602,822 28,28",
        "-stroke",
        "rgba(255,255,255,0.20)",
        "-strokewidth",
        "2",
        "-fill",
        "none",
        "-draw",
        "roundrectangle 38,38 602,822 28,28",
        "-stroke",
        "none",
        # Sello superior MD
        "-fill",
        "#00B4D8",
        "-draw",
        "roundrectangle 72,82 146,156 18,18",
        "-fill",
        "#FFFFFF",
        "-font",
        "DejaVu-Sans-Bold",
        "-pointsize",
        "32",
        "-gravity",
        "NorthWest",
        "-annotate",
        "+82+103",
        "MD",
        "-fill",
        "#E0F2FE",
        "-pointsize",
        "18",
        "-annotate",
        "+164+96",
        "REFACCIONES 2R",
        "-fill",
        "rgba(255,255,255,0.72)",
        "-font",
        "DejaVu-Sans",
        "-pointsize",
        "15",
        "-annotate",
        "+164+124",
        esc(rev_line),
        # Línea de acento
        "-fill",
        "#38BDF8",
        "-draw",
        "rectangle 72,226 168,232",
        # Familia principal
        "-fill",
        "#FFFFFF",
        "-font",
        "DejaVu-Sans-Bold",
        "-pointsize",
        "58",
        "-annotate",
        "+72+258",
        esc(model_family.upper()),
        # Versión
        "-fill",
        "#E0F2FE",
        "-font",
        "DejaVu-Sans-Bold",
        "-pointsize",
        "30",
        "-annotate",
        "+72+338",
        esc(subtitle_line),
        # Chip 2R
        "-fill",
        "rgba(255,255,255,0.16)",
        "-draw",
        "roundrectangle 72,664 218,710 10,10",
        "-fill",
        "#FFFFFF",
        "-font",
        "DejaVu-Sans-Bold",
        "-pointsize",
        "18",
        "-annotate",
        "+90+677",
        "2 RUEDAS",
        # Resumen inferior
        "-fill",
        "rgba(255,255,255,0.88)",
        "-font",
        "DejaVu-Sans",
        "-pointsize",
        "20",
        "-annotate",
        "+72+738",
        esc(stats_line),
        "-fill",
        "rgba(224,242,254,0.68)",
        "-pointsize",
        "15",
        "-annotate",
        "+72+774",
        esc(title),
        "-quality",
        "88",
        str(dst_webp),
    ]
    subprocess.run(cmd, check=True)


def extract_single_pdf(
    pdf_path: Path,
    out_dir: Path,
    override_id: str = "",
    override_name: str = "",
    override_family: str = "",
    override_version: str = "",
    override_year: str = "",
) -> dict[str, Any]:
    data = pdf_path.read_bytes()
    objs = parse_pdf_objects(data)
    page_bodies = extract_page_objects(objs)
    if not page_bodies:
        raise ValueError(f"No se encontraron páginas en {pdf_path}")

    p1_stream = get_page_stream_text(objs, page_bodies[0])
    cover_title = extract_cover_title(p1_stream)
    meta = infer_meta_from_filename(pdf_path, cover_title)

    catalog_id = override_id.strip() or meta["id"]
    model_family = override_family.strip() or meta["modelFamily"]
    version = override_version.strip() or meta["version"]
    year = override_year.strip() or meta["year"]
    revision = meta["revision"] or year
    catalog_name = override_name.strip() or meta["name"]
    display_title = meta["displayTitle"] or catalog_name

    plates_by_no: dict[str, dict[str, Any]] = {}
    plate_order: list[str] = []
    parts_out: list[dict[str, Any]] = []

    plates_dir = out_dir / "plates" / catalog_id
    plates_dir.mkdir(parents=True, exist_ok=True)
    xobj_map_global: dict[str, int] = {}

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        for p_idx, page_body in enumerate(page_bodies[1:], start=2):
            xobj_map = extract_xobject_map(page_body)
            if xobj_map:
                xobj_map_global.update(xobj_map)

            stream = get_page_stream_text(objs, page_body)
            if len(stream.strip()) < 100:
                continue  # página en blanco final

            items = extract_tm_texts(stream)
            parsed = parse_plate_page_items(items)
            if not parsed:
                continue

            plate_no = parsed["plateNo"]
            img_ref_match = re.search(r"/(I\d+)\s+Do", stream)
            img_ref = img_ref_match.group(1) if img_ref_match else ""

            if plate_no not in plates_by_no:
                plate_num_pad = f"{int(plate_no):03d}" if plate_no.isdigit() else slugify(plate_no)
                plate_id = f"{catalog_id}::p{plate_num_pad}"
                image_rel = f"plates/{catalog_id}/plate_{plate_num_pad}.webp"
                image_dst = out_dir / image_rel

                w, h = 768, 962
                oid = xobj_map_global.get(img_ref)
                if oid and oid in objs:
                    _, img_bytes = get_object_stream(objs, oid)
                    raw_jpg = tmp_path / f"plate_{plate_num_pad}.jpg"
                    raw_jpg.write_bytes(img_bytes)
                    w, h = convert_image_to_webp(raw_jpg, image_dst, quality=86)

                plates_by_no[plate_no] = {
                    "id": plate_id,
                    "catalogId": catalog_id,
                    "plateNo": plate_no,
                    "titleEn": parsed["titleEn"],
                    "titleEs": parsed["titleEs"],
                    "imagePath": image_rel,
                    "width": w,
                    "height": h,
                    "pdfSpreadPages": [p_idx],
                }
                plate_order.append(plate_no)
            else:
                plates_by_no[plate_no]["pdfSpreadPages"].append(p_idx)

            plate_id = plates_by_no[plate_no]["id"]
            for row in parsed["rows"]:
                part: dict[str, Any] = {
                    "code": row["code"],
                    "catalogId": catalog_id,
                    "plateId": plate_id,
                    "figNo": row["figNo"],
                    "descEn": row["descEn"],
                    "descEs": row["descEs"],
                    "qty": {"std": row["qty"]},
                    "lpgOnly": False,
                }
                if row["notes"]:
                    part["notes"] = row["notes"]
                parts_out.append(part)

    plates_out = [plates_by_no[pno] for pno in plate_order]
    today = _dt.date.today().isoformat()

    cover_rel = f"covers/{catalog_id}.webp"
    generate_cover_webp(
        title=display_title,
        model_family=model_family,
        version=version,
        revision=revision,
        plate_count=len(plates_out),
        part_count=len(parts_out),
        dst_webp=out_dir / cover_rel,
    )

    catalog_meta: dict[str, Any] = {
        "id": catalog_id,
        "name": catalog_name,
        "segment": "2R",
        "modelFamily": model_family,
        "version": version,
        "year": year or undefined_to_empty(revision),
        "revision": revision,
        "plateCount": len(plates_out),
        "partCount": len(parts_out),
        "coverPath": cover_rel,
        "updatedAt": today,
    }

    bundle = {
        "schemaVersion": 1,
        "generatedAt": _dt.datetime.now(_dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "catalogs": [catalog_meta],
        "plates": plates_out,
        "parts": parts_out,
        "replacements": [],
        "kits": [],
    }

    # Guardar JSON individual del catálogo (útil para subir/actualizar uno por uno desde Ajustes)
    cat_json_path = out_dir / f"{catalog_id}.json"
    cat_json_path.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    return bundle


def undefined_to_empty(val: str | None) -> str:
    return val or ""


def merge_bundles(existing: dict[str, Any] | None, new_bundles: list[dict[str, Any]]) -> dict[str, Any]:
    cat_map: dict[str, dict[str, Any]] = {}
    plates: list[dict[str, Any]] = []
    parts: list[dict[str, Any]] = []
    replacements: list[dict[str, Any]] = []
    kits: list[dict[str, Any]] = []

    incoming_ids = {c["id"] for b in new_bundles for c in b["catalogs"]}

    if existing:
        for c in existing.get("catalogs", []):
            if c.get("segment") == "2R" and c.get("id") not in incoming_ids:
                cat_map[c["id"]] = c
        kept_ids = set(cat_map.keys())
        plates.extend([p for p in existing.get("plates", []) if p.get("catalogId") in kept_ids])
        parts.extend([p for p in existing.get("parts", []) if p.get("catalogId") in kept_ids])
        replacements.extend([r for r in existing.get("replacements", []) if r.get("catalogId") in kept_ids])
        kits.extend([k for k in existing.get("kits", []) if k.get("catalogId") in kept_ids])

    for b in new_bundles:
        for c in b["catalogs"]:
            cat_map[c["id"]] = c
        plates.extend(b["plates"])
        parts.extend(b["parts"])
        replacements.extend(b.get("replacements", []))
        kits.extend(b.get("kits", []))

    catalogs_sorted = sorted(
        cat_map.values(),
        key=lambda c: (
            (c.get("modelFamily") or "").lower(),
            (c.get("name") or "").lower(),
            (c.get("revision") or c.get("year") or "").lower(),
        ),
    )

    return {
        "schemaVersion": 1,
        "generatedAt": _dt.datetime.now(_dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "catalogs": catalogs_sorted,
        "plates": plates,
        "parts": parts,
        "replacements": replacements,
        "kits": kits,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Extractor de catálogos PDF 2R (MD Suite MCL)")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--pdf", type=Path, help="Ruta a un archivo PDF individual")
    src.add_argument("--batch", type=Path, help="Carpeta con múltiples PDFs 2R para procesar en lote")
    parser.add_argument("--out", type=Path, default=Path("public/catalog-data"), help="Carpeta de salida")
    parser.add_argument("--id", default="", help="ID manual (solo modo --pdf)")
    parser.add_argument("--name", default="", help="Nombre manual (solo modo --pdf)")
    parser.add_argument("--model-family", default="", help="Familia de modelo (ej. Avenger)")
    parser.add_argument("--version", default="", help="Versión del modelo (ej. 150 Street BSIV)")
    parser.add_argument("--year", default="", help="Año del catálogo (ej. 2023)")
    parser.add_argument(
        "--keep-existing",
        action="store_true",
        help="Fusiona los catálogos nuevos con el catalog_index.json existente",
    )
    args = parser.parse_args()

    out_dir: Path = args.out
    out_dir.mkdir(parents=True, exist_ok=True)

    pdf_files: list[Path]
    if args.pdf:
        pdf_files = [args.pdf]
    else:
        pdf_files = sorted(args.batch.glob("*.pdf"))
        if not pdf_files:
            print(f"No se encontraron archivos PDF en {args.batch}", file=sys.stderr)
            return 1

    bundles: list[dict[str, Any]] = []
    for pdf in pdf_files:
        print(f"Extrayendo: {pdf.name} ...")
        b = extract_single_pdf(
            pdf,
            out_dir,
            override_id=args.id if len(pdf_files) == 1 else "",
            override_name=args.name if len(pdf_files) == 1 else "",
            override_family=args.model_family if len(pdf_files) == 1 else "",
            override_version=args.version if len(pdf_files) == 1 else "",
            override_year=args.year if len(pdf_files) == 1 else "",
        )
        c = b["catalogs"][0]
        print(
            f"  OK -> {c['id']} | familia={c['modelFamily']} | "
            f"{c['plateCount']} láminas | {c['partCount']} piezas | rev={c['revision']}"
        )
        bundles.append(b)

    index_path = out_dir / "catalog_index.json"
    existing = None
    if args.keep_existing and index_path.exists():
        existing = json.loads(index_path.read_text(encoding="utf-8"))

    merged = merge_bundles(existing, bundles)
    index_path.write_text(json.dumps(merged, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(
        f"\nÍndice generado: {index_path} -> "
        f"{len(merged['catalogs'])} catálogos, {len(merged['plates'])} láminas, {len(merged['parts'])} piezas."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
