//! 多格式本地序列导出：DICOM (.zip)、NIfTI-1 (.nii.gz 或科研包 .zip)、PNG 切片集 (.zip)。

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Cursor, Read, Write};
use std::path::Path;

use byteorder::{ByteOrder, LittleEndian};
use flate2::Compression;
use flate2::write::GzEncoder;
use pacs_codec::{GrayLut, VoiFunction, Window};
use serde::{Deserialize, Serialize};
use zip::CompressionMethod;
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

use crate::mpr::decode_stored_values;
use crate::state::{ExportSeriesData, PixelFormat, ViewerError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExportFormat {
    Dicom,
    Nifti,
    Png,
}

impl ExportFormat {
    pub fn parse(raw: &str) -> Result<Self, ViewerError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "dicom" | "dcm" => Ok(Self::Dicom),
            "nifti" | "nii" | "nii.gz" => Ok(Self::Nifti),
            "png" => Ok(Self::Png),
            other => Err(ViewerError::Unsupported(format!(
                "不支持的导出格式: {other}"
            ))),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct ExportMaskSliceInput {
    pub slice_index: u32,
    pub rle_runs: Vec<u32>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ExportMaskSegmentInput {
    pub segment_number: u8,
    pub label: String,
    pub description: Option<String>,
    pub color: [u8; 3],
    pub opacity: f32,
    pub tags: Vec<String>,
    pub slices: Vec<ExportMaskSliceInput>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ExportAnnotationOverlayInput {
    pub slice_index: u32,
    pub png_bytes: Vec<u8>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct ExportExtras {
    pub annotations_json: Option<serde_json::Value>,
    #[serde(default)]
    pub annotation_overlays: Vec<ExportAnnotationOverlayInput>,
    #[serde(default)]
    pub mask_segments: Vec<ExportMaskSegmentInput>,
}

impl ExportExtras {
    pub fn has_any(&self) -> bool {
        self.annotations_json.is_some()
            || !self.annotation_overlays.is_empty()
            || !self.mask_segments.is_empty()
    }

    pub fn has_bundle_files(&self) -> bool {
        self.annotations_json.is_some() || !self.mask_segments.is_empty()
    }
}

#[derive(Clone, Debug, Serialize)]
struct MaskSegmentMeta {
    segment_number: u8,
    label: String,
    description: Option<String>,
    color: [u8; 3],
    opacity: f32,
    tags: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LocalExportResult {
    pub destination: String,
    pub format: String,
    pub slice_count: usize,
    pub bytes_written: u64,
}

pub struct PngRenderOptions<'a> {
    pub window_center: Option<f64>,
    pub window_width: Option<f64>,
    pub voi_function: Option<&'a str>,
    pub inverted: bool,
}

pub fn export_series_to_path(
    data: &ExportSeriesData,
    format: ExportFormat,
    destination: &Path,
    png_options: PngRenderOptions<'_>,
    extras: &ExportExtras,
) -> Result<LocalExportResult, ViewerError> {
    if data.frames.is_empty() {
        return Err(ViewerError::Unsupported("没有可导出的切片".to_owned()));
    }

    match format {
        ExportFormat::Dicom => export_dicom_zip(data, destination, extras),
        ExportFormat::Nifti => export_nifti(data, destination, extras),
        ExportFormat::Png => export_png_zip(data, destination, png_options, extras),
    }
}

fn export_dicom_zip(
    data: &ExportSeriesData,
    destination: &Path,
    extras: &ExportExtras,
) -> Result<LocalExportResult, ViewerError> {
    if data.is_nifti {
        return Err(ViewerError::Unsupported(
            "本地 NIfTI 文件暂不支持导出为 DICOM，请选择 NIfTI 或 PNG 格式".to_owned(),
        ));
    }

    let file = File::create(destination)?;
    let mut zip = ZipWriter::new(BufWriter::new(file));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut seen_paths = HashSet::new();
    let mut used_names = HashSet::new();
    let mut count = 0_usize;

    for path in &data.source_paths {
        if !seen_paths.insert(path.clone()) || !path.is_file() {
            continue;
        }
        count += 1;
        let base = path
            .file_name()
            .and_then(|value| value.to_str())
            .filter(|value| !value.trim().is_empty())
            .map_or_else(|| format!("slice_{count:04}.dcm"), ToOwned::to_owned);
        let entry_name = if used_names.insert(base.clone()) {
            base
        } else {
            let unique = format!("{count:04}_{base}");
            used_names.insert(unique.clone());
            unique
        };
        zip.start_file(&entry_name, options)
            .map_err(|err| ViewerError::Unsupported(format!("写入 ZIP 失败: {err}")))?;
        let mut src = File::open(path)?;
        let mut buf = Vec::new();
        src.read_to_end(&mut buf)?;
        zip.write_all(&buf)?;
    }

    if count == 0 {
        return Err(ViewerError::Unsupported(
            "没有找到原始 DICOM 文件可供打包".to_owned(),
        ));
    }

    if let Some(annotations) = &extras.annotations_json {
        write_json_zip_entry(&mut zip, options, "annotations.json", annotations)?;
    }
    if !extras.mask_segments.is_empty() {
        let mask_gz = build_mask_nifti_gz_bytes(data, &extras.mask_segments)?;
        zip.start_file("masks/mask.nii.gz", options)
            .map_err(|err| ViewerError::Unsupported(format!("写入 Mask NIfTI 失败: {err}")))?;
        zip.write_all(&mask_gz)?;
        let meta = build_mask_metadata(&extras.mask_segments);
        write_json_zip_entry(&mut zip, options, "masks/masks_meta.json", &meta)?;
    }

    let writer = zip
        .finish()
        .map_err(|err| ViewerError::Unsupported(format!("完成 DICOM ZIP 打包失败: {err}")))?;
    drop(writer);
    let bytes_written = std::fs::metadata(destination)?.len();

    Ok(LocalExportResult {
        destination: destination.to_string_lossy().into_owned(),
        format: "dicom".to_owned(),
        slice_count: count,
        bytes_written,
    })
}

fn export_nifti(
    data: &ExportSeriesData,
    destination: &Path,
    extras: &ExportExtras,
) -> Result<LocalExportResult, ViewerError> {
    let image_gz = build_image_nifti_gz_bytes(data)?;
    if !extras.has_bundle_files() {
        let mut file = BufWriter::new(File::create(destination)?);
        file.write_all(&image_gz)?;
        file.flush()?;
        let bytes_written = std::fs::metadata(destination)?.len();
        return Ok(LocalExportResult {
            destination: destination.to_string_lossy().into_owned(),
            format: "nifti".to_owned(),
            slice_count: data.frames.len(),
            bytes_written,
        });
    }

    let file = File::create(destination)?;
    let mut zip = ZipWriter::new(BufWriter::new(file));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    zip.start_file("image.nii.gz", options)
        .map_err(|err| ViewerError::Unsupported(format!("写入 NIfTI 原图失败: {err}")))?;
    zip.write_all(&image_gz)?;

    if !extras.mask_segments.is_empty() {
        let mask_gz = build_mask_nifti_gz_bytes(data, &extras.mask_segments)?;
        zip.start_file("mask.nii.gz", options)
            .map_err(|err| ViewerError::Unsupported(format!("写入 Mask NIfTI 失败: {err}")))?;
        zip.write_all(&mask_gz)?;
        let meta = build_mask_metadata(&extras.mask_segments);
        write_json_zip_entry(&mut zip, options, "masks_meta.json", &meta)?;
    }

    if let Some(annotations) = &extras.annotations_json {
        write_json_zip_entry(&mut zip, options, "annotations.json", annotations)?;
    }

    let writer = zip
        .finish()
        .map_err(|err| ViewerError::Unsupported(format!("完成 NIfTI 科研包打包失败: {err}")))?;
    drop(writer);
    let bytes_written = std::fs::metadata(destination)?.len();

    Ok(LocalExportResult {
        destination: destination.to_string_lossy().into_owned(),
        format: "nifti".to_owned(),
        slice_count: data.frames.len(),
        bytes_written,
    })
}

fn write_json_zip_entry<W: Write + std::io::Seek, T: Serialize>(
    zip: &mut ZipWriter<W>,
    options: SimpleFileOptions,
    name: &str,
    value: &T,
) -> Result<(), ViewerError> {
    let payload = serde_json::to_vec_pretty(value)
        .map_err(|err| ViewerError::Unsupported(format!("序列化 {name} 失败: {err}")))?;
    zip.start_file(name, options)
        .map_err(|err| ViewerError::Unsupported(format!("写入 {name} 失败: {err}")))?;
    zip.write_all(&payload)?;
    Ok(())
}

fn build_mask_metadata(segments: &[ExportMaskSegmentInput]) -> Vec<MaskSegmentMeta> {
    segments
        .iter()
        .map(|segment| MaskSegmentMeta {
            segment_number: segment.segment_number,
            label: segment.label.clone(),
            description: segment.description.clone(),
            color: segment.color,
            opacity: segment.opacity,
            tags: segment.tags.clone(),
        })
        .collect()
}

fn decode_rle_runs(runs: &[u32], pixel_count: usize) -> Result<Vec<u8>, ViewerError> {
    if runs.is_empty() || pixel_count == 0 {
        return Err(ViewerError::Unsupported("Mask RLE 数据为空".to_owned()));
    }
    let mut output = vec![0_u8; pixel_count];
    let mut offset = 0_usize;
    let mut value = 0_u8;
    for (idx, &run) in runs.iter().enumerate() {
        let len = run as usize;
        if len == 0 && idx != 0 {
            return Err(ViewerError::Unsupported("Mask RLE 包含空游程".to_owned()));
        }
        let next = offset
            .checked_add(len)
            .ok_or_else(|| ViewerError::Unsupported("Mask RLE 长度溢出".to_owned()))?;
        if next > pixel_count {
            return Err(ViewerError::Unsupported(
                "Mask RLE 超出图像像素范围".to_owned(),
            ));
        }
        if value == 1 {
            output[offset..next].fill(1);
        }
        offset = next;
        value = if value == 0 { 1 } else { 0 };
    }
    if offset != pixel_count {
        return Err(ViewerError::Unsupported(
            "Mask RLE 像素总数不匹配".to_owned(),
        ));
    }
    Ok(output)
}

fn lps_to_ras(v: [f64; 3]) -> [f64; 3] {
    [-v[0], -v[1], v[2]]
}

fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn norm3(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn validate_nifti_geometry(
    data: &ExportSeriesData,
) -> Result<(u32, u32, usize, Vec<u8>), ViewerError> {
    let first = &data.frames[0];
    if !first.pixel_format.is_grayscale() {
        return Err(ViewerError::Unsupported(
            "彩色影像暂不支持导出为灰阶 NIfTI 体数据".to_owned(),
        ));
    }
    let cols = first.cols;
    let rows = first.rows;
    let slices = data.frames.len();
    for frame in &data.frames {
        if frame.cols != cols || frame.rows != rows || !frame.pixel_format.is_grayscale() {
            return Err(ViewerError::Unsupported(
                "序列内切片尺寸或像素格式不一致，无法构建单个 3D NIfTI".to_owned(),
            ));
        }
    }

    let dx = first.col_spacing_mm.filter(|v| *v > 0.0).unwrap_or(1.0);
    let dy = first.row_spacing_mm.filter(|v| *v > 0.0).unwrap_or(1.0);
    let orient = first.orientation.unwrap_or([1.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
    let row_dir_lps = [orient[0], orient[1], orient[2]];
    let col_dir_lps = [orient[3], orient[4], orient[5]];
    let origin_lps = first.position.unwrap_or([0.0, 0.0, 0.0]);

    let slice_step_lps = if slices >= 2 {
        if let (Some(p0), Some(p1)) = (first.position, data.frames[1].position) {
            let delta = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            if norm3(delta) > 1e-6 {
                delta
            } else {
                cross3(row_dir_lps, col_dir_lps)
            }
        } else {
            cross3(row_dir_lps, col_dir_lps)
        }
    } else {
        cross3(row_dir_lps, col_dir_lps)
    };
    let dz = norm3(slice_step_lps).max(1e-3);

    let col_vec_ras = lps_to_ras([
        row_dir_lps[0] * dx,
        row_dir_lps[1] * dx,
        row_dir_lps[2] * dx,
    ]);
    let row_vec_ras = lps_to_ras([
        col_dir_lps[0] * dy,
        col_dir_lps[1] * dy,
        col_dir_lps[2] * dy,
    ]);
    let slice_vec_ras = lps_to_ras(slice_step_lps);
    let origin_ras = lps_to_ras(origin_lps);

    let mut header = vec![0_u8; 352];
    LittleEndian::write_i32(&mut header[0..4], 348);
    LittleEndian::write_i16(&mut header[40..42], if slices > 1 { 3 } else { 2 });
    LittleEndian::write_i16(
        &mut header[42..44],
        i16::try_from(cols).map_err(|_| ViewerError::Unsupported("Cols 溢出".to_owned()))?,
    );
    LittleEndian::write_i16(
        &mut header[44..46],
        i16::try_from(rows).map_err(|_| ViewerError::Unsupported("Rows 溢出".to_owned()))?,
    );
    LittleEndian::write_i16(
        &mut header[46..48],
        if slices > 1 {
            i16::try_from(slices).map_err(|_| ViewerError::Unsupported("Slices 溢出".to_owned()))?
        } else {
            1
        },
    );
    LittleEndian::write_f32(&mut header[76..80], 1.0);
    LittleEndian::write_f32(&mut header[80..84], dx as f32);
    LittleEndian::write_f32(&mut header[84..88], dy as f32);
    LittleEndian::write_f32(&mut header[88..92], dz as f32);
    LittleEndian::write_f32(&mut header[108..112], 352.0);
    LittleEndian::write_f32(&mut header[112..116], 1.0);
    LittleEndian::write_f32(&mut header[116..120], 0.0);
    header[123] = 2;
    LittleEndian::write_i16(&mut header[254..256], 1);
    LittleEndian::write_f32(&mut header[280..284], col_vec_ras[0] as f32);
    LittleEndian::write_f32(&mut header[284..288], row_vec_ras[0] as f32);
    LittleEndian::write_f32(&mut header[288..292], slice_vec_ras[0] as f32);
    LittleEndian::write_f32(&mut header[292..296], origin_ras[0] as f32);
    LittleEndian::write_f32(&mut header[296..300], col_vec_ras[1] as f32);
    LittleEndian::write_f32(&mut header[300..304], row_vec_ras[1] as f32);
    LittleEndian::write_f32(&mut header[304..308], slice_vec_ras[1] as f32);
    LittleEndian::write_f32(&mut header[308..312], origin_ras[1] as f32);
    LittleEndian::write_f32(&mut header[312..316], col_vec_ras[2] as f32);
    LittleEndian::write_f32(&mut header[316..320], row_vec_ras[2] as f32);
    LittleEndian::write_f32(&mut header[320..324], slice_vec_ras[2] as f32);
    LittleEndian::write_f32(&mut header[324..328], origin_ras[2] as f32);
    header[344..348].copy_from_slice(b"n+1\0");

    Ok((cols, rows, slices, header))
}

fn build_image_nifti_gz_bytes(data: &ExportSeriesData) -> Result<Vec<u8>, ViewerError> {
    let (cols, rows, _slices, mut header) = validate_nifti_geometry(data)?;
    LittleEndian::write_i16(&mut header[70..72], 16); // DT_FLOAT32
    LittleEndian::write_i16(&mut header[72..74], 32); // bitpix

    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&header)?;

    let voxel_count = cols as usize * rows as usize;
    let mut stored = Vec::with_capacity(voxel_count);
    let mut out_bytes = Vec::with_capacity(voxel_count * 4);
    for frame in &data.frames {
        stored.clear();
        decode_stored_values(
            &frame.bytes,
            frame.bits_allocated,
            &frame.pipeline,
            &mut stored,
        );
        let slope = frame.pipeline.modality_lut.slope as f32;
        let inter = frame.pipeline.modality_lut.intercept as f32;
        out_bytes.clear();
        for &val in &stored {
            let physical = val * slope + inter;
            out_bytes.extend_from_slice(&physical.to_le_bytes());
        }
        encoder.write_all(&out_bytes)?;
    }

    encoder.finish().map_err(ViewerError::from)
}

fn build_mask_nifti_gz_bytes(
    data: &ExportSeriesData,
    segments: &[ExportMaskSegmentInput],
) -> Result<Vec<u8>, ViewerError> {
    let (cols, rows, slices, mut header) = validate_nifti_geometry(data)?;
    LittleEndian::write_i16(&mut header[70..72], 2); // DT_UINT8
    LittleEndian::write_i16(&mut header[72..74], 8); // bitpix

    let pixel_count = cols as usize * rows as usize;
    let mut volume = vec![0_u8; pixel_count * slices];
    for segment in segments {
        let label_value = segment.segment_number.max(1);
        for slice in &segment.slices {
            let idx = slice.slice_index as usize;
            if idx >= slices {
                continue;
            }
            let mask_slice = decode_rle_runs(&slice.rle_runs, pixel_count)?;
            let target = &mut volume[idx * pixel_count..(idx + 1) * pixel_count];
            for (dst, &src) in target.iter_mut().zip(mask_slice.iter()) {
                if src != 0 {
                    *dst = label_value;
                }
            }
        }
    }

    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&header)?;
    encoder.write_all(&volume)?;
    encoder.finish().map_err(ViewerError::from)
}

fn export_png_zip(
    data: &ExportSeriesData,
    destination: &Path,
    png_options: PngRenderOptions<'_>,
    extras: &ExportExtras,
) -> Result<LocalExportResult, ViewerError> {
    let file = File::create(destination)?;
    let mut zip = ZipWriter::new(BufWriter::new(file));
    let zip_options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let custom_function =
        png_options
            .voi_function
            .map(|raw| match raw.trim().to_ascii_uppercase().as_str() {
                "LINEAR_EXACT" => VoiFunction::LinearExact,
                "SIGMOID" => VoiFunction::Sigmoid,
                _ => VoiFunction::Linear,
            });

    let composite_mode = !extras.mask_segments.is_empty() || !extras.annotation_overlays.is_empty();

    let mut overlay_by_slice: HashMap<usize, &[u8]> = HashMap::new();
    for item in &extras.annotation_overlays {
        overlay_by_slice.insert(item.slice_index as usize, &item.png_bytes);
    }

    struct MaskSlicePaint {
        mask: Vec<u8>,
        color: [u8; 3],
        opacity: f32,
    }
    let mut masks_by_slice: HashMap<usize, Vec<MaskSlicePaint>> = HashMap::new();
    if composite_mode {
        for segment in &extras.mask_segments {
            for slice in &segment.slices {
                let slice_idx = slice.slice_index as usize;
                let Some(frame) = data.frames.get(slice_idx) else {
                    continue;
                };
                let pixel_count = frame.rows as usize * frame.cols as usize;
                let decoded = decode_rle_runs(&slice.rle_runs, pixel_count)?;
                masks_by_slice
                    .entry(slice_idx)
                    .or_default()
                    .push(MaskSlicePaint {
                        mask: decoded,
                        color: segment.color,
                        opacity: segment.opacity.clamp(0.0, 1.0),
                    });
            }
        }
    }

    for (idx, frame) in data.frames.iter().enumerate() {
        let mut png_buf = Vec::new();
        let pixel_count = frame.rows as usize * frame.cols as usize;

        if !composite_mode {
            let mut encoder = png::Encoder::new(&mut png_buf, frame.cols, frame.rows);
            encoder.set_depth(png::BitDepth::Eight);
            match frame.pixel_format {
                PixelFormat::Rgb8 => {
                    encoder.set_color(png::ColorType::Rgb);
                    let mut writer = encoder.write_header().map_err(|err| {
                        ViewerError::Unsupported(format!("编码 PNG 头失败: {err}"))
                    })?;
                    if png_options.inverted {
                        let inverted: Vec<u8> = frame.bytes.iter().map(|b| 255 - b).collect();
                        writer.write_image_data(&inverted).map_err(|err| {
                            ViewerError::Unsupported(format!("写入 PNG 像素失败: {err}"))
                        })?;
                    } else {
                        writer.write_image_data(&frame.bytes).map_err(|err| {
                            ViewerError::Unsupported(format!("写入 PNG 像素失败: {err}"))
                        })?;
                    }
                }
                PixelFormat::Gray8 | PixelFormat::Gray16 => {
                    encoder.set_color(png::ColorType::Grayscale);
                    let gray = render_grayscale_8bit(frame, &png_options, custom_function);
                    let mut writer = encoder.write_header().map_err(|err| {
                        ViewerError::Unsupported(format!("编码 PNG 头失败: {err}"))
                    })?;
                    writer.write_image_data(&gray).map_err(|err| {
                        ViewerError::Unsupported(format!("写入 PNG 像素失败: {err}"))
                    })?;
                }
            }
        } else {
            let mut rgb = match frame.pixel_format {
                PixelFormat::Rgb8 => {
                    let mut out = Vec::with_capacity(pixel_count * 3);
                    for &b in frame.bytes.iter().take(pixel_count * 3) {
                        out.push(if png_options.inverted { 255 - b } else { b });
                    }
                    out.resize(pixel_count * 3, 0);
                    out
                }
                PixelFormat::Gray8 | PixelFormat::Gray16 => {
                    let gray = render_grayscale_8bit(frame, &png_options, custom_function);
                    let mut out = Vec::with_capacity(pixel_count * 3);
                    for g in gray {
                        out.extend_from_slice(&[g, g, g]);
                    }
                    out
                }
            };

            if let Some(paints) = masks_by_slice.get(&idx) {
                for paint in paints {
                    let alpha = paint.opacity;
                    let inv = 1.0 - alpha;
                    for (p, &flag) in paint.mask.iter().enumerate() {
                        if flag != 0 {
                            let base = p * 3;
                            rgb[base] = (f32::from(rgb[base]) * inv
                                + f32::from(paint.color[0]) * alpha)
                                .round()
                                .clamp(0.0, 255.0) as u8;
                            rgb[base + 1] = (f32::from(rgb[base + 1]) * inv
                                + f32::from(paint.color[1]) * alpha)
                                .round()
                                .clamp(0.0, 255.0)
                                as u8;
                            rgb[base + 2] = (f32::from(rgb[base + 2]) * inv
                                + f32::from(paint.color[2]) * alpha)
                                .round()
                                .clamp(0.0, 255.0)
                                as u8;
                        }
                    }
                }
            }

            if let Some(overlay_bytes) = overlay_by_slice.get(&idx) {
                blend_png_overlay(&mut rgb, frame.cols, frame.rows, overlay_bytes)?;
            }

            let mut encoder = png::Encoder::new(&mut png_buf, frame.cols, frame.rows);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_color(png::ColorType::Rgb);
            let mut writer = encoder
                .write_header()
                .map_err(|err| ViewerError::Unsupported(format!("编码合成 PNG 头失败: {err}")))?;
            writer
                .write_image_data(&rgb)
                .map_err(|err| ViewerError::Unsupported(format!("写入合成 PNG 像素失败: {err}")))?;
        }

        zip.start_file(format!("slice_{:04}.png", idx + 1), zip_options)
            .map_err(|err| ViewerError::Unsupported(format!("写入 PNG ZIP 条目失败: {err}")))?;
        zip.write_all(&png_buf)?;
    }

    let writer = zip
        .finish()
        .map_err(|err| ViewerError::Unsupported(format!("完成 PNG ZIP 打包失败: {err}")))?;
    drop(writer);
    let bytes_written = std::fs::metadata(destination)?.len();

    Ok(LocalExportResult {
        destination: destination.to_string_lossy().into_owned(),
        format: "png".to_owned(),
        slice_count: data.frames.len(),
        bytes_written,
    })
}

fn render_grayscale_8bit(
    frame: &crate::state::ExportFrameData,
    png_options: &PngRenderOptions<'_>,
    custom_function: Option<VoiFunction>,
) -> Vec<u8> {
    let window = match (png_options.window_center, png_options.window_width) {
        (Some(center), Some(width)) if center.is_finite() && width.is_finite() && width > 0.0 => {
            Window {
                center,
                width,
                explanation: None,
                function: custom_function.unwrap_or_else(|| {
                    frame
                        .pipeline
                        .windows
                        .first()
                        .map_or(VoiFunction::Linear, |w| w.function)
                }),
            }
        }
        _ => frame.pipeline.windows.first().cloned().unwrap_or(Window {
            center: 40.0,
            width: 400.0,
            explanation: None,
            function: VoiFunction::Linear,
        }),
    };
    let lut = GrayLut::build(&frame.pipeline, Some(&window), Some(frame.bits_allocated));
    let pixel_count = frame.rows as usize * frame.cols as usize;
    let mut gray = Vec::with_capacity(pixel_count);
    if frame.bits_allocated == 8 {
        for &b in frame.bytes.iter().take(pixel_count) {
            let v = lut.lookup(u16::from(b));
            gray.push(if png_options.inverted { 255 - v } else { v });
        }
    } else {
        for chunk in frame.bytes.chunks_exact(2).take(pixel_count) {
            let raw = u16::from_le_bytes([chunk[0], chunk[1]]);
            let v = lut.lookup(raw);
            gray.push(if png_options.inverted { 255 - v } else { v });
        }
    }
    gray
}

fn blend_png_overlay(
    rgb: &mut [u8],
    cols: u32,
    rows: u32,
    overlay_png: &[u8],
) -> Result<(), ViewerError> {
    let decoder = png::Decoder::new(Cursor::new(overlay_png));
    let mut reader = decoder
        .read_info()
        .map_err(|err| ViewerError::Unsupported(format!("解码标注叠加层失败: {err}")))?;
    let mut buf = vec![0_u8; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|err| ViewerError::Unsupported(format!("读取标注叠加层帧失败: {err}")))?;
    if info.width != cols || info.height != rows {
        return Ok(());
    }
    let pixel_count = cols as usize * rows as usize;
    let src = &buf[..info.buffer_size()];
    match info.color_type {
        png::ColorType::Rgba => {
            for (p, rgba) in src.chunks_exact(4).take(pixel_count).enumerate() {
                let a = f32::from(rgba[3]) / 255.0;
                if a <= 0.0 {
                    continue;
                }
                let inv = 1.0 - a;
                let base = p * 3;
                rgb[base] = (f32::from(rgb[base]) * inv + f32::from(rgba[0]) * a)
                    .round()
                    .clamp(0.0, 255.0) as u8;
                rgb[base + 1] = (f32::from(rgb[base + 1]) * inv + f32::from(rgba[1]) * a)
                    .round()
                    .clamp(0.0, 255.0) as u8;
                rgb[base + 2] = (f32::from(rgb[base + 2]) * inv + f32::from(rgba[2]) * a)
                    .round()
                    .clamp(0.0, 255.0) as u8;
            }
        }
        png::ColorType::Rgb => {
            for (p, src_rgb) in src.chunks_exact(3).take(pixel_count).enumerate() {
                if src_rgb == [0, 0, 0] {
                    continue;
                }
                let base = p * 3;
                rgb[base] = src_rgb[0];
                rgb[base + 1] = src_rgb[1];
                rgb[base + 2] = src_rgb[2];
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nifti::load_nifti;
    use crate::state::ExportFrameData;
    use pacs_codec::{ModalityLut, Photometric, Pipeline};
    use tempfile::tempdir;
    use zip::ZipArchive;

    fn sample_export_data() -> ExportSeriesData {
        let pipeline = Pipeline {
            modality_lut: ModalityLut {
                slope: 2.0,
                intercept: -1024.0,
                unit: Some("HU"),
            },
            windows: vec![Window {
                center: 0.0,
                width: 1000.0,
                explanation: None,
                function: VoiFunction::Linear,
            }],
            photometric: Photometric::Monochrome2,
            bits_stored: 16,
            signed: false,
        };
        let slice0: Vec<u8> = [400_u16, 512, 600, 700]
            .into_iter()
            .flat_map(u16::to_le_bytes)
            .collect();
        let slice1: Vec<u8> = [450_u16, 550, 650, 800]
            .into_iter()
            .flat_map(u16::to_le_bytes)
            .collect();
        ExportSeriesData {
            is_nifti: false,
            source_paths: Vec::new(),
            frames: vec![
                ExportFrameData {
                    bytes: slice0,
                    rows: 2,
                    cols: 2,
                    bits_allocated: 16,
                    pixel_format: PixelFormat::Gray16,
                    pipeline: pipeline.clone(),
                    position: Some([-10.0, -20.0, 30.0]),
                    orientation: Some([1.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
                    row_spacing_mm: Some(1.5),
                    col_spacing_mm: Some(2.0),
                },
                ExportFrameData {
                    bytes: slice1,
                    rows: 2,
                    cols: 2,
                    bits_allocated: 16,
                    pixel_format: PixelFormat::Gray16,
                    pipeline,
                    position: Some([-10.0, -20.0, 35.0]),
                    orientation: Some([1.0, 0.0, 0.0, 0.0, 1.0, 0.0]),
                    row_spacing_mm: Some(1.5),
                    col_spacing_mm: Some(2.0),
                },
            ],
        }
    }

    fn sample_extras_with_overlay() -> ExportExtras {
        // 2x2 RGBA overlay where top-left pixel is opaque yellow (255, 209, 102, 255).
        let mut overlay_png = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut overlay_png, 2, 2);
            enc.set_depth(png::BitDepth::Eight);
            enc.set_color(png::ColorType::Rgba);
            let mut w = enc.write_header().unwrap();
            w.write_image_data(&[255, 209, 102, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
                .unwrap();
        }
        ExportExtras {
            annotations_json: Some(serde_json::json!({
                "annotations": [{ "id": "a1", "kind": "length", "summary": "10.0 mm" }]
            })),
            annotation_overlays: vec![ExportAnnotationOverlayInput {
                slice_index: 0,
                png_bytes: overlay_png,
            }],
            mask_segments: vec![ExportMaskSegmentInput {
                segment_number: 2,
                label: "结节".to_owned(),
                description: None,
                color: [255, 0, 0],
                opacity: 0.5,
                tags: vec!["结节".to_owned()],
                slices: vec![ExportMaskSliceInput {
                    slice_index: 1,
                    // 0,1,1,1 in 4 pixels -> 1 zero, 3 ones
                    rle_runs: vec![1, 3],
                }],
            }],
        }
    }

    #[test]
    fn nifti_export_roundtrips_through_loader_preserving_physical_values() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("out.nii.gz");
        let data = sample_export_data();
        let res = export_series_to_path(
            &data,
            ExportFormat::Nifti,
            &dest,
            PngRenderOptions {
                window_center: None,
                window_width: None,
                voi_function: None,
                inverted: false,
            },
            &ExportExtras::default(),
        )
        .unwrap();
        assert_eq!(res.slice_count, 2);

        let reloaded = load_nifti(&dest).unwrap();
        assert_eq!(reloaded.slices.len(), 2);
        let first_bytes = &reloaded.slices[0].bytes;
        let q0 = u16::from_le_bytes([first_bytes[0], first_bytes[1]]);
        let phys0 = reloaded.slices[0]
            .pipeline
            .modality_lut
            .apply(f64::from(q0));
        assert!((phys0 - (-224.0)).abs() < 0.1);
        assert!((reloaded.slices[0].position[0] - (-10.0)).abs() < 1e-4);
        assert!((reloaded.slices[1].position[2] - 35.0).abs() < 1e-4);
    }

    #[test]
    fn nifti_bundle_with_mask_and_annotations_preserves_alignment_and_labels() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("bundle.zip");
        let data = sample_export_data();
        let extras = sample_extras_with_overlay();
        export_series_to_path(
            &data,
            ExportFormat::Nifti,
            &dest,
            PngRenderOptions {
                window_center: None,
                window_width: None,
                voi_function: None,
                inverted: false,
            },
            &extras,
        )
        .unwrap();

        let mut archive = ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        assert!(archive.by_name("image.nii.gz").is_ok());
        assert!(archive.by_name("annotations.json").is_ok());
        assert!(archive.by_name("masks_meta.json").is_ok());

        let mask_path = dir.path().join("extracted_mask.nii.gz");
        {
            let mut mf = archive.by_name("mask.nii.gz").unwrap();
            let mut bytes = Vec::new();
            mf.read_to_end(&mut bytes).unwrap();
            std::fs::write(&mask_path, bytes).unwrap();
        }
        let reloaded_mask = load_nifti(&mask_path).unwrap();
        assert_eq!(reloaded_mask.slices.len(), 2);
        assert_eq!(reloaded_mask.slices[0].bytes.as_slice(), &[0, 0, 0, 0]);
        assert_eq!(reloaded_mask.slices[1].bytes.as_slice(), &[0, 2, 2, 2]);
        assert!((reloaded_mask.slices[0].position[0] - (-10.0)).abs() < 1e-4);
    }

    #[test]
    fn png_export_creates_valid_zip_with_png_slices() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("slices.zip");
        let data = sample_export_data();
        let res = export_series_to_path(
            &data,
            ExportFormat::Png,
            &dest,
            PngRenderOptions {
                window_center: Some(0.0),
                window_width: Some(1000.0),
                voi_function: Some("LINEAR"),
                inverted: false,
            },
            &ExportExtras::default(),
        )
        .unwrap();
        assert_eq!(res.slice_count, 2);

        let mut archive = ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        assert_eq!(archive.len(), 2);
        let mut first = archive.by_name("slice_0001.png").unwrap();
        let mut magic = [0_u8; 8];
        first.read_exact(&mut magic).unwrap();
        assert_eq!(&magic, b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn png_export_composites_mask_and_annotation_overlay_into_rgb() {
        let dir = tempdir().unwrap();
        let dest = dir.path().join("annotated.zip");
        let data = sample_export_data();
        let extras = sample_extras_with_overlay();
        export_series_to_path(
            &data,
            ExportFormat::Png,
            &dest,
            PngRenderOptions {
                window_center: Some(0.0),
                window_width: Some(1000.0),
                voi_function: Some("LINEAR"),
                inverted: false,
            },
            &extras,
        )
        .unwrap();

        let mut archive = ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        let mut s0_bytes = Vec::new();
        archive
            .by_name("slice_0001.png")
            .unwrap()
            .read_to_end(&mut s0_bytes)
            .unwrap();
        let dec0 = png::Decoder::new(Cursor::new(s0_bytes));
        let mut r0 = dec0.read_info().unwrap();
        let mut buf0 = vec![0_u8; r0.output_buffer_size()];
        let info0 = r0.next_frame(&mut buf0).unwrap();
        assert_eq!(info0.color_type, png::ColorType::Rgb);
        // Top-left pixel blended with opaque yellow (255, 209, 102)
        assert_eq!(&buf0[0..3], &[255, 209, 102]);

        let mut s1_bytes = Vec::new();
        archive
            .by_name("slice_0002.png")
            .unwrap()
            .read_to_end(&mut s1_bytes)
            .unwrap();
        let dec1 = png::Decoder::new(Cursor::new(s1_bytes));
        let mut r1 = dec1.read_info().unwrap();
        let mut buf1 = vec![0_u8; r1.output_buffer_size()];
        r1.next_frame(&mut buf1).unwrap();
        // Second pixel has red mask tint (r > g == b)
        assert!(buf1[3] > buf1[4] && buf1[4] == buf1[5]);
    }

    #[test]
    fn dicom_zip_includes_sidecars_when_extras_provided() {
        let dir = tempdir().unwrap();
        let src_dcm = dir.path().join("inst1.dcm");
        std::fs::write(&src_dcm, b"DICM_FAKE").unwrap();
        let mut data = sample_export_data();
        data.source_paths = vec![src_dcm, dir.path().join("inst2.dcm")];
        std::fs::write(&data.source_paths[1], b"DICM_FAKE_2").unwrap();
        let dest = dir.path().join("dicom_with_extras.zip");
        let extras = sample_extras_with_overlay();
        export_series_to_path(
            &data,
            ExportFormat::Dicom,
            &dest,
            PngRenderOptions {
                window_center: None,
                window_width: None,
                voi_function: None,
                inverted: false,
            },
            &extras,
        )
        .unwrap();

        let mut archive = ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        assert!(archive.by_name("inst1.dcm").is_ok());
        assert!(archive.by_name("inst2.dcm").is_ok());
        assert!(archive.by_name("annotations.json").is_ok());
        assert!(archive.by_name("masks/mask.nii.gz").is_ok());
        assert!(archive.by_name("masks/masks_meta.json").is_ok());
    }
}
