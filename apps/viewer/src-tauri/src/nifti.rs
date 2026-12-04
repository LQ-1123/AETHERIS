//! 纯 Rust NIfTI-1 (`.nii` / `.nii.gz`) 本地影像解析器。

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use std::sync::Arc;

use byteorder::{BigEndian, ByteOrder, LittleEndian};
use flate2::read::GzDecoder;
use pacs_codec::{ModalityLut, Photometric, Pipeline, VoiFunction, Window};
use pacs_core::spacing::{PixelSpacing, Source, Spacing};

use crate::state::{PatientStudyInfo, PixelFormat, ViewerError};

/// 解析后的 NIfTI-1 单体数据（按轴位 k=0..nz-1 切片组织，统一映射为 DICOM LPS 空间）。
pub struct LoadedNifti {
    pub patient: PatientStudyInfo,
    pub slices: Vec<NiftiSlice>,
    pub warnings: Vec<String>,
}

pub struct NiftiSlice {
    pub bytes: Arc<Vec<u8>>,
    pub rows: u32,
    pub cols: u32,
    pub bits_allocated: u16,
    pub pixel_format: PixelFormat,
    pub photometric_interpretation: String,
    pub pipeline: Pipeline,
    pub spacing: PixelSpacing,
    pub position: [f64; 3],
    pub orientation: [f64; 6],
    pub instance_number: i32,
}

#[derive(Clone, Copy)]
enum Endian {
    Little,
    Big,
}

impl Endian {
    fn read_i16(self, bytes: &[u8]) -> i16 {
        match self {
            Self::Little => LittleEndian::read_i16(bytes),
            Self::Big => BigEndian::read_i16(bytes),
        }
    }

    fn read_u16(self, bytes: &[u8]) -> u16 {
        match self {
            Self::Little => LittleEndian::read_u16(bytes),
            Self::Big => BigEndian::read_u16(bytes),
        }
    }

    fn read_i32(self, bytes: &[u8]) -> i32 {
        match self {
            Self::Little => LittleEndian::read_i32(bytes),
            Self::Big => BigEndian::read_i32(bytes),
        }
    }

    fn read_f32(self, bytes: &[u8]) -> f32 {
        match self {
            Self::Little => LittleEndian::read_f32(bytes),
            Self::Big => BigEndian::read_f32(bytes),
        }
    }

    fn read_f64(self, bytes: &[u8]) -> f64 {
        match self {
            Self::Little => LittleEndian::read_f64(bytes),
            Self::Big => BigEndian::read_f64(bytes),
        }
    }
}

pub fn is_nifti_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    name.ends_with(".nii") || name.ends_with(".nii.gz")
}

fn read_nifti_bytes(path: &Path) -> Result<Vec<u8>, ViewerError> {
    let file = File::open(path)?;
    let mut reader = BufReader::new(file);
    let mut magic = [0_u8; 2];
    let n = reader.read(&mut magic)?;
    let mut all = Vec::new();
    if n == 2 && magic == [0x1f, 0x8b] {
        drop(reader);
        let file = File::open(path)?;
        let mut decoder = GzDecoder::new(BufReader::new(file));
        decoder.read_to_end(&mut all)?;
    } else {
        all.extend_from_slice(&magic[..n]);
        reader.read_to_end(&mut all)?;
    }
    Ok(all)
}

fn unit_scale_mm(xyzt_units: i32) -> f64 {
    match xyzt_units & 0x07 {
        1 => 1000.0, // meters
        3 => 0.001,  // micrometers
        _ => 1.0,    // 2 = mm, 0 = unknown -> treat as mm
    }
}

fn ras_to_lps(v: [f64; 3]) -> [f64; 3] {
    [-v[0], -v[1], v[2]]
}

fn norm3(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn normalize_or(v: [f64; 3], fallback: [f64; 3]) -> ([f64; 3], f64) {
    let len = norm3(v);
    if len > 1e-6 && len.is_finite() {
        ([v[0] / len, v[1] / len, v[2] / len], len)
    } else {
        (fallback, 1.0)
    }
}

pub fn load_nifti(path: &Path) -> Result<LoadedNifti, ViewerError> {
    let data = read_nifti_bytes(path)?;
    if data.len() < 348 {
        return Err(ViewerError::Unsupported(format!(
            "{} 文件长度不足 348 字节，不是有效 NIfTI-1 文件",
            path.display()
        )));
    }

    let endian = if LittleEndian::read_i32(&data[0..4]) == 348 {
        Endian::Little
    } else if BigEndian::read_i32(&data[0..4]) == 348 {
        Endian::Big
    } else {
        return Err(ViewerError::Unsupported(format!(
            "{} 不是有效的 NIfTI-1 头（sizeof_hdr != 348）",
            path.display()
        )));
    };

    let magic = &data[344..348];
    if magic != b"n+1\0" {
        if magic == b"ni1\0" {
            return Err(ViewerError::Unsupported(
                "暂不支持分离的 .hdr/.img (ni1) 格式，请转换为单文件 .nii 或 .nii.gz".to_owned(),
            ));
        }
        return Err(ViewerError::Unsupported(format!(
            "{} 缺少 NIfTI-1 魔数 n+1",
            path.display()
        )));
    }

    let mut dim = [0_i16; 8];
    for (idx, item) in dim.iter_mut().enumerate() {
        let start = 40 + idx * 2;
        *item = endian.read_i16(&data[start..start + 2]);
    }
    let ndim = dim[0];
    if !(2..=7).contains(&ndim) || dim[1] <= 0 || dim[2] <= 0 {
        return Err(ViewerError::Unsupported(format!(
            "不支持的 NIfTI 维度: dim={dim:?}"
        )));
    }
    let cols = dim[1] as usize;
    let rows = dim[2] as usize;
    let slices = if ndim >= 3 && dim[3] > 0 {
        dim[3] as usize
    } else {
        1
    };
    let timepoints = if ndim >= 4 && dim[4] > 0 {
        dim[4] as usize
    } else {
        1
    };

    let datatype = endian.read_i16(&data[70..72]);
    let bytes_per_voxel = match datatype {
        2 | 256 => 1_usize, // UINT8 | INT8
        4 | 512 => 2_usize, // INT16 | UINT16
        8 | 16 => 4_usize,  // INT32 | FLOAT32
        64 => 8_usize,      // FLOAT64
        other => {
            return Err(ViewerError::Unsupported(format!(
                "暂不支持 NIfTI datatype={other}（仅支持 uint8/int8/int16/uint16/int32/float32/float64）"
            )));
        }
    };

    let mut pixdim = [0_f32; 8];
    for (idx, item) in pixdim.iter_mut().enumerate() {
        let start = 76 + idx * 4;
        *item = endian.read_f32(&data[start..start + 4]);
    }
    let qfac = if pixdim[0] < 0.0 { -1.0_f64 } else { 1.0_f64 };

    let vox_offset_raw = endian.read_f32(&data[108..112]);
    let vox_offset = if vox_offset_raw.is_finite() && vox_offset_raw >= 348.0 {
        vox_offset_raw.round() as usize
    } else {
        348
    };

    let raw_slope = f64::from(endian.read_f32(&data[112..116]));
    let raw_inter = f64::from(endian.read_f32(&data[116..120]));
    let (rescale_slope, rescale_inter) = if raw_slope.is_finite() && raw_slope != 0.0 {
        (
            raw_slope,
            if raw_inter.is_finite() {
                raw_inter
            } else {
                0.0
            },
        )
    } else {
        (1.0, 0.0)
    };

    let xyzt_units = endian.read_i32(&data[123..127]);
    let scale_mm = unit_scale_mm(xyzt_units);
    let dx = f64::from(pixdim[1]).abs();
    let dy = f64::from(pixdim[2]).abs();
    let dz = f64::from(pixdim[3]).abs();
    let dx_mm = if dx > 1e-6 && dx.is_finite() {
        dx * scale_mm
    } else {
        1.0
    };
    let dy_mm = if dy > 1e-6 && dy.is_finite() {
        dy * scale_mm
    } else {
        1.0
    };
    let dz_mm = if dz > 1e-6 && dz.is_finite() {
        dz * scale_mm
    } else {
        1.0
    };

    let qform_code = endian.read_i16(&data[252..254]);
    let sform_code = endian.read_i16(&data[254..256]);

    let (col_ras, row_ras, slice_ras, origin_ras) = if sform_code > 0 {
        let mut s = [0_f64; 12];
        for (idx, item) in s.iter_mut().enumerate() {
            let start = 280 + idx * 4;
            *item = f64::from(endian.read_f32(&data[start..start + 4]));
        }
        (
            [s[0] * scale_mm, s[4] * scale_mm, s[8] * scale_mm],
            [s[1] * scale_mm, s[5] * scale_mm, s[9] * scale_mm],
            [s[2] * scale_mm, s[6] * scale_mm, s[10] * scale_mm],
            [s[3] * scale_mm, s[7] * scale_mm, s[11] * scale_mm],
        )
    } else if qform_code > 0 {
        let b = f64::from(endian.read_f32(&data[256..260]));
        let c = f64::from(endian.read_f32(&data[260..264]));
        let d = f64::from(endian.read_f32(&data[264..268]));
        let qx = f64::from(endian.read_f32(&data[268..272])) * scale_mm;
        let qy = f64::from(endian.read_f32(&data[272..276])) * scale_mm;
        let qz = f64::from(endian.read_f32(&data[276..280])) * scale_mm;
        let a = (1.0 - (b * b + c * c + d * d).min(1.0)).sqrt();
        let r00 = a * a + b * b - c * c - d * d;
        let r01 = 2.0 * (b * c - a * d);
        let r02 = 2.0 * (b * d + a * c);
        let r10 = 2.0 * (b * c + a * d);
        let r11 = a * a + c * c - b * b - d * d;
        let r12 = 2.0 * (c * d - a * b);
        let r20 = 2.0 * (b * d - a * c);
        let r21 = 2.0 * (c * d + a * b);
        let r22 = a * a + d * d - b * b - c * c;
        (
            [r00 * dx_mm, r10 * dx_mm, r20 * dx_mm],
            [r01 * dy_mm, r11 * dy_mm, r21 * dy_mm],
            [r02 * dz_mm * qfac, r12 * dz_mm * qfac, r22 * dz_mm * qfac],
            [qx, qy, qz],
        )
    } else {
        (
            [dx_mm, 0.0, 0.0],
            [0.0, dy_mm, 0.0],
            [0.0, 0.0, dz_mm],
            [0.0, 0.0, 0.0],
        )
    };

    let (row_dir_lps, col_spacing_mm) = normalize_or(ras_to_lps(col_ras), [-1.0, 0.0, 0.0]);
    let (col_dir_lps, row_spacing_mm) = normalize_or(ras_to_lps(row_ras), [0.0, -1.0, 0.0]);
    let slice_step_lps = ras_to_lps(slice_ras);
    let origin_lps = ras_to_lps(origin_ras);
    let orientation = [
        row_dir_lps[0],
        row_dir_lps[1],
        row_dir_lps[2],
        col_dir_lps[0],
        col_dir_lps[1],
        col_dir_lps[2],
    ];

    let voxels_per_slice = cols * rows;
    let total_voxels = voxels_per_slice * slices;
    let required_bytes = total_voxels
        .checked_mul(bytes_per_voxel)
        .ok_or_else(|| ViewerError::Unsupported("NIfTI 体素尺寸溢出".to_owned()))?;
    if data.len() < vox_offset.saturating_add(required_bytes) {
        return Err(ViewerError::Unsupported(format!(
            "{} 体素数据不完整（需要 {} 字节，实际 {} 字节）",
            path.display(),
            vox_offset + required_bytes,
            data.len()
        )));
    }
    let voxel_data = &data[vox_offset..vox_offset + required_bytes];

    // 将第 t=0 帧体数据解码成线性缓冲（u8 / i16 / u16 原样保留；其他类型线性量化到 u16 + rescale）。
    let (pixel_format, bits_allocated, signed, mod_lut, mut physical_samples, slice_buffers) =
        decode_volume_slices(
            voxel_data,
            voxels_per_slice,
            slices,
            datatype,
            endian,
            rescale_slope,
            rescale_inter,
        );

    let default_windows = compute_window_presets(&mut physical_samples);
    let pipeline = Pipeline {
        modality_lut: mod_lut,
        windows: default_windows,
        photometric: Photometric::Monochrome2,
        bits_stored: bits_allocated,
        signed,
    };
    let spacing = PixelSpacing::Physical(Spacing {
        row_mm: row_spacing_mm,
        column_mm: col_spacing_mm,
        source: Source::PixelSpacing,
    });

    let mut slice_list = Vec::with_capacity(slices);
    for (k, bytes) in slice_buffers.into_iter().enumerate() {
        let kf = k as f64;
        let position = [
            origin_lps[0] + kf * slice_step_lps[0],
            origin_lps[1] + kf * slice_step_lps[1],
            origin_lps[2] + kf * slice_step_lps[2],
        ];
        slice_list.push(NiftiSlice {
            bytes: Arc::new(bytes),
            rows: rows as u32,
            cols: cols as u32,
            bits_allocated,
            pixel_format,
            photometric_interpretation: "MONOCHROME2".to_owned(),
            pipeline: pipeline.clone(),
            spacing,
            position,
            orientation,
            instance_number: (k + 1) as i32,
        });
    }

    let descrip = String::from_utf8_lossy(&data[148..228])
        .trim_end_matches('\0')
        .trim()
        .to_owned();
    let filename = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("NIfTI")
        .to_owned();

    let mut warnings = Vec::new();
    if timepoints > 1 {
        warnings.push(format!(
            "该 NIfTI 包含 {timepoints} 个时间/通道维，当前仅加载第 1 个三维体数据 (t=0)"
        ));
    }

    Ok(LoadedNifti {
        patient: PatientStudyInfo {
            patient_name: Some(filename.clone()),
            patient_id: Some("LOCAL-NIFTI".to_owned()),
            patient_sex: None,
            patient_birth_date: None,
            study_date: None,
            accession_number: None,
            modality: Some("NIFTI".to_owned()),
            study_description: if descrip.is_empty() {
                Some("本地 NIfTI 体积".to_owned())
            } else {
                Some(descrip)
            },
            series_description: Some(filename),
        },
        slices: slice_list,
        warnings,
    })
}

fn decode_volume_slices(
    voxel_data: &[u8],
    voxels_per_slice: usize,
    slices: usize,
    datatype: i16,
    endian: Endian,
    slope: f64,
    inter: f64,
) -> (PixelFormat, u16, bool, ModalityLut, Vec<f64>, Vec<Vec<u8>>) {
    let mut samples = Vec::with_capacity((voxels_per_slice * slices).min(262_144));
    let stride = ((voxels_per_slice * slices) / 65_536).max(1);

    match datatype {
        2 if (slope - 1.0).abs() < 1e-9 && inter.abs() < 1e-9 => {
            let mut out = Vec::with_capacity(slices);
            for k in 0..slices {
                let start = k * voxels_per_slice;
                let slice = &voxel_data[start..start + voxels_per_slice];
                for (i, &val) in slice.iter().enumerate() {
                    if (start + i).is_multiple_of(stride) {
                        samples.push(f64::from(val));
                    }
                }
                out.push(slice.to_vec());
            }
            return (
                PixelFormat::Gray8,
                8,
                false,
                ModalityLut::default(),
                samples,
                out,
            );
        }
        4 | 512 => {
            let signed = datatype == 4;
            let mut out = Vec::with_capacity(slices);
            for k in 0..slices {
                let mut buf = Vec::with_capacity(voxels_per_slice * 2);
                let slice_base = k * voxels_per_slice;
                for i in 0..voxels_per_slice {
                    let off = (slice_base + i) * 2;
                    let raw_bytes = &voxel_data[off..off + 2];
                    let val_u16 = if signed {
                        let v = endian.read_i16(raw_bytes);
                        if (slice_base + i).is_multiple_of(stride) {
                            samples.push(f64::from(v) * slope + inter);
                        }
                        v as u16
                    } else {
                        let v = endian.read_u16(raw_bytes);
                        if (slice_base + i).is_multiple_of(stride) {
                            samples.push(f64::from(v) * slope + inter);
                        }
                        v
                    };
                    buf.extend_from_slice(&val_u16.to_le_bytes());
                }
                out.push(buf);
            }
            return (
                PixelFormat::Gray16,
                16,
                signed,
                ModalityLut {
                    slope,
                    intercept: inter,
                    unit: None,
                },
                samples,
                out,
            );
        }
        _ => {}
    }

    // Universal float/int32/int8/scaled-u8 path -> quantize cleanly to u16 + linear rescale.
    let bytes_per_voxel = match datatype {
        2 | 256 => 1,
        8 | 16 => 4,
        64 => 8,
        _ => 4,
    };
    let total = voxels_per_slice * slices;
    let mut phys = Vec::with_capacity(total);
    let mut min_val = f64::INFINITY;
    let mut max_val = f64::NEG_INFINITY;

    for idx in 0..total {
        let off = idx * bytes_per_voxel;
        let raw = match datatype {
            2 => f64::from(voxel_data[off]),
            256 => f64::from(voxel_data[off] as i8),
            8 => f64::from(endian.read_i32(&voxel_data[off..off + 4])),
            16 => f64::from(endian.read_f32(&voxel_data[off..off + 4])),
            64 => endian.read_f64(&voxel_data[off..off + 8]),
            _ => 0.0,
        };
        let value = raw * slope + inter;
        if value.is_finite() {
            if value < min_val {
                min_val = value;
            }
            if value > max_val {
                max_val = value;
            }
            phys.push(value);
            if idx.is_multiple_of(stride) {
                samples.push(value);
            }
        } else {
            phys.push(0.0);
        }
    }

    if !min_val.is_finite() || !max_val.is_finite() {
        min_val = 0.0;
        max_val = 1.0;
    }
    let span = max_val - min_val;
    let quant_slope = if span > 1e-12 { span / 65535.0 } else { 1.0 };
    let quant_inter = min_val;

    let mut out = Vec::with_capacity(slices);
    for k in 0..slices {
        let start = k * voxels_per_slice;
        let mut buf = Vec::with_capacity(voxels_per_slice * 2);
        for &value in &phys[start..start + voxels_per_slice] {
            let q = if span > 1e-12 {
                ((value - quant_inter) / quant_slope)
                    .round()
                    .clamp(0.0, 65535.0) as u16
            } else {
                0
            };
            buf.extend_from_slice(&q.to_le_bytes());
        }
        out.push(buf);
    }

    (
        PixelFormat::Gray16,
        16,
        false,
        ModalityLut {
            slope: quant_slope,
            intercept: quant_inter,
            unit: None,
        },
        samples,
        out,
    )
}

fn compute_window_presets(samples: &mut [f64]) -> Vec<Window> {
    if samples.is_empty() {
        return vec![Window {
            center: 128.0,
            width: 256.0,
            explanation: Some("默认窗".to_owned()),
            function: VoiFunction::Linear,
        }];
    }
    samples.sort_by(|a, b| a.total_cmp(b));
    let min_v = samples[0];
    let max_v = samples[samples.len() - 1];
    let p1 = samples[(samples.len() / 100).min(samples.len() - 1)];
    let p99 = samples[((samples.len() * 99) / 100).min(samples.len() - 1)];

    let mut windows = Vec::new();
    let w_robust = (p99 - p1).max(1.0);
    let c_robust = (p99 + p1) * 0.5;
    windows.push(Window {
        center: c_robust,
        width: w_robust,
        explanation: Some("自动窗 (1%-99%)".to_owned()),
        function: VoiFunction::Linear,
    });
    let w_full = (max_val_diff(max_v, min_v)).max(1.0);
    let c_full = (max_v + min_v) * 0.5;
    if (w_full - w_robust).abs() > 1.0 || (c_full - c_robust).abs() > 1.0 {
        windows.push(Window {
            center: c_full,
            width: w_full,
            explanation: Some("全动态范围".to_owned()),
            function: VoiFunction::Linear,
        });
    }
    windows
}

fn max_val_diff(max_v: f64, min_v: f64) -> f64 {
    let diff = max_v - min_v;
    if diff.is_finite() && diff > 0.0 {
        diff
    } else {
        1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::GzEncoder;
    use std::io::Write;
    use tempfile::tempdir;

    fn build_test_nifti(
        cols: i16,
        rows: i16,
        slices: i16,
        datatype: i16,
        voxels: &[u8],
    ) -> Vec<u8> {
        let mut buf = vec![0_u8; 352 + voxels.len()];
        LittleEndian::write_i32(&mut buf[0..4], 348);
        LittleEndian::write_i16(&mut buf[40..42], 3);
        LittleEndian::write_i16(&mut buf[42..44], cols);
        LittleEndian::write_i16(&mut buf[44..46], rows);
        LittleEndian::write_i16(&mut buf[46..48], slices);
        LittleEndian::write_i16(&mut buf[70..72], datatype);
        LittleEndian::write_i16(&mut buf[72..74], 32);
        LittleEndian::write_f32(&mut buf[76..80], 1.0);
        LittleEndian::write_f32(&mut buf[80..84], 1.5);
        LittleEndian::write_f32(&mut buf[84..88], 2.0);
        LittleEndian::write_f32(&mut buf[88..92], 3.0);
        LittleEndian::write_f32(&mut buf[108..112], 352.0);
        LittleEndian::write_f32(&mut buf[112..116], 2.0); // slope
        LittleEndian::write_f32(&mut buf[116..120], -10.0); // inter
        buf[123] = 2; // mm
        // sform_code = 1 with simple scaled RAS matrix
        LittleEndian::write_i16(&mut buf[254..256], 1);
        LittleEndian::write_f32(&mut buf[280..284], 1.5);
        LittleEndian::write_f32(&mut buf[284..288], 0.0);
        LittleEndian::write_f32(&mut buf[288..292], 0.0);
        LittleEndian::write_f32(&mut buf[292..296], 10.0);
        LittleEndian::write_f32(&mut buf[296..300], 0.0);
        LittleEndian::write_f32(&mut buf[300..304], 2.0);
        LittleEndian::write_f32(&mut buf[304..308], 0.0);
        LittleEndian::write_f32(&mut buf[308..312], 20.0);
        LittleEndian::write_f32(&mut buf[312..316], 0.0);
        LittleEndian::write_f32(&mut buf[316..320], 0.0);
        LittleEndian::write_f32(&mut buf[320..324], 3.0);
        LittleEndian::write_f32(&mut buf[324..328], 30.0);
        buf[344..348].copy_from_slice(b"n+1\0");
        buf[352..].copy_from_slice(voxels);
        buf
    }

    #[test]
    fn loads_gzipped_float32_nifti_with_ras_to_lps_and_rescale() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("sample.nii.gz");
        let values = [0.0_f32, 5.0, 10.0, 20.0, 30.0, 40.0, 50.0, 100.0];
        let mut raw = Vec::new();
        for v in values {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        let nii = build_test_nifti(2, 2, 2, 16, &raw);
        let file = File::create(&path).unwrap();
        let mut enc = GzEncoder::new(file, Compression::default());
        enc.write_all(&nii).unwrap();
        enc.finish().unwrap();

        let loaded = load_nifti(&path).unwrap();
        assert_eq!(loaded.slices.len(), 2);
        let first = &loaded.slices[0];
        assert_eq!((first.cols, first.rows), (2, 2));
        // RAS origin (10, 20, 30) -> LPS (-10, -20, 30)
        assert!((first.position[0] - (-10.0)).abs() < 1e-4);
        assert!((first.position[1] - (-20.0)).abs() < 1e-4);
        assert!((first.position[2] - 30.0).abs() < 1e-4);
        assert!((loaded.slices[1].position[2] - 33.0).abs() < 1e-4);

        // Verify quantized physical values match (value * 2 - 10)
        let last_bytes = &loaded.slices[1].bytes;
        let q_last = u16::from_le_bytes([last_bytes[6], last_bytes[7]]);
        let phys_last = first.pipeline.modality_lut.apply(f64::from(q_last));
        assert!((phys_last - 190.0).abs() < 0.05);
    }
}
