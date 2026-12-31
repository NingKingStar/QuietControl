//! Compare only the part of the last client image used as a wheel target.
//! Retain per-tile fingerprints, not a second full image.
use super::*;
use std::hash::{DefaultHasher, Hasher};
const SIDE: usize = 32;

pub(crate) struct Tiles {
    width: usize,
    height: usize,
    hashes: Vec<u64>,
}
impl Tiles {
    pub(crate) fn matches(&self, other: &Self, [x, y, w, h]: [i32; 4]) -> bool {
        if self.width != other.width
            || self.height != other.height
            || x < 0
            || y < 0
            || w <= 0
            || h <= 0
        {
            return false;
        }
        let (left, top, right, bottom) = (
            x as usize,
            y as usize,
            x as usize + w as usize,
            y as usize + h as usize,
        );
        if right > self.width || bottom > self.height {
            return false;
        }
        let cols = self.width.div_ceil(SIDE);
        (top / SIDE..bottom.div_ceil(SIDE)).all(|r| {
            let a = r * cols + left / SIDE;
            let b = r * cols + right.div_ceil(SIDE);
            self.hashes[a..b] == other.hashes[a..b]
        })
    }
}

#[repr(C)]
struct Data {
    width: u32,
    height: u32,
    stride: i32,
    format: i32,
    scan: *const u8,
    reserved: usize,
}

unsafe fn fingerprints(data: &Data, w: usize, h: usize) -> Capture<Tiles> {
    if data.scan.is_null()
        || data.width as usize != w
        || data.height as usize != h
        || data.format != 0x21808
        || !(w * 3..=w * 3 + 3).contains(&(data.stride.unsigned_abs() as usize))
    {
        return Err("invalid RGB layout".into());
    }
    let mut hashes = Vec::with_capacity(w.div_ceil(SIDE) * h.div_ceil(SIDE));
    for y in (0..h).step_by(SIDE) {
        for x in (0..w).step_by(SIDE) {
            let mut hash = DefaultHasher::new();
            for r in y..(y + SIDE).min(h) {
                // GDI+ owns this 24bpp bitmap until UnlockBits. Exclude row
                // padding and respect negative stride for a bottom-up DIB.
                let p = data
                    .scan
                    .offset(r as isize * data.stride as isize)
                    .add(3 * x);
                hash.write(std::slice::from_raw_parts(p, (w - x).min(SIDE) * 3));
            }
            hashes.push(hash.finish());
        }
    }
    Ok(Tiles {
        width: w,
        height: h,
        hashes,
    })
}
pub(super) unsafe fn read(gdip: &Library, image: H, w: i32, h: i32) -> Capture<Tiles> {
    let lock = symbol!(
        gdip,
        GdipBitmapLockBits,
        unsafe extern "system" fn(H, *const i32, u32, i32, *mut Data) -> i32
    );
    let unlock = symbol!(
        gdip,
        GdipBitmapUnlockBits,
        unsafe extern "system" fn(H, *mut Data) -> i32
    );
    let mut data: Data = std::mem::zeroed();
    if lock(image, [0, 0, w, h].as_ptr(), 1, 0x21808, &mut data) != 0 {
        return Err("cannot read client bitmap".into());
    }
    let tiles = fingerprints(&data, w as usize, h as usize);
    if unlock(image, &mut data) != 0 {
        return Err("cannot release client bitmap".into());
    }
    tiles
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_tile_and_negative_stride() {
        let mut bytes = vec![0u8; 104 * 66];
        let mut d = Data {
            width: 34,
            height: 66,
            stride: -104,
            format: 0x21808,
            scan: bytes[65 * 104..].as_ptr(),
            reserved: 0,
        };
        let a = unsafe { fingerprints(&d, 34, 66).unwrap() };
        bytes[101] = 17;
        let b = unsafe { fingerprints(&d, 34, 66).unwrap() };
        assert!(a.matches(&b, [0, 0, 32, 64]));
        assert!(!a.matches(&b, [31, 63, 3, 3]));
        assert!(!a.matches(&b, [0, 0, 35, 65]));
        d.stride = 3;
        assert!(unsafe { fingerprints(&d, 34, 66) }.is_err());
    }
}
