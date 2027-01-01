//! Shared bounds checks before GPU uploads and native plane access.
use anyhow::{Result, ensure};

pub(crate) fn dimensions(width: u32, height: u32) -> Result<()> {
    ensure!(
        width >= 2 && height >= 2 && width.is_multiple_of(2) && height.is_multiple_of(2),
        "4:2:0 frames require positive even dimensions, got {width}x{height}"
    );
    Ok(())
}

pub(crate) fn plane(len: usize, stride: u32, row_bytes: u32, rows: u32) -> Result<()> {
    ensure!(
        rows > 0 && row_bytes > 0 && stride >= row_bytes,
        "invalid plane dimensions or stride"
    );
    let needed = (rows as usize - 1)
        .checked_mul(stride as usize)
        .and_then(|n| n.checked_add(row_bytes as usize))
        .ok_or_else(|| anyhow::anyhow!("plane dimensions overflow"))?;
    ensure!(len >= needed, "plane requires {needed} bytes, got {len}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_padded_rows_without_requiring_trailing_padding() {
        assert!(plane(12, 8, 4, 2).is_ok());
        assert!(plane(11, 8, 4, 2).is_err());
        assert!(plane(8, 2, 4, 2).is_err());
        assert!(plane(0, 0, 0, 0).is_err());
    }
    #[test]
    fn rejects_unsupported_frame_sizes() {
        assert!(dimensions(1280, 720).is_ok());
        for (w, h) in [(0, 2), (2, 0), (1, 2), (2, 3)] {
            assert!(dimensions(w, h).is_err());
        }
    }
}
