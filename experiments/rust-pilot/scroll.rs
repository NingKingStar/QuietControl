//! One vertical wheel event, sent only to an owned isolated window. A
//! successful message send alone is not evidence of a scroll.
use super::*;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct ScrollInfo {
    bytes: u32,
    mask: u32,
    min: i32,
    max: i32,
    page: u32,
    pos: i32,
    tracking: i32,
}
#[link(name = "user32")]
extern "system" {
    fn PostMessageW(h: H, msg: u32, w: usize, l: H) -> i32;
    fn GetScrollInfo(h: H, bar: i32, info: *mut ScrollInfo) -> i32;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Range {
    first: i32,
    last: i32,
    current: i32,
    page: u32,
}
impl Range {
    fn from_info(info: ScrollInfo) -> Reply<Self> {
        let last = i64::from(info.max) - i64::from(info.page.saturating_sub(1));
        need(
            last > i64::from(info.min) && info.min <= info.pos && i64::from(info.pos) <= last,
            "目标没有可核实的垂直滚动范围",
        )?;
        Ok(Self {
            first: info.min,
            last: last as i32,
            current: info.pos,
            page: info.page,
        })
    }
    fn read(h: H) -> Reply<Self> {
        let mut info = ScrollInfo {
            bytes: std::mem::size_of::<ScrollInfo>() as u32,
            mask: 7,
            ..Default::default()
        };
        // SB_VERT, SIF_RANGE | SIF_PAGE | SIF_POS. No caller-supplied HWND.
        need(
            unsafe { GetWindowLongW(h, -16) } & 0x00200000 != 0
                && unsafe { GetScrollInfo(h, 1, &mut info) } != 0,
            "目标未提供可核实的垂直滚动条",
        )?;
        Self::from_info(info)
    }
    fn at_edge(self, up: bool) -> bool {
        self.current == if up { self.first } else { self.last }
    }
    fn moved(self, other: Self, up: bool) -> Reply<bool> {
        need(
            (self.first, self.last, self.page) == (other.first, other.last, other.page),
            "滚动范围已变化",
        )?;
        if other.current == self.current {
            return Ok(false);
        }
        need((other.current < self.current) == up, "滚动方向与预期不符")?;
        Ok(true)
    }
}

fn pack_screen([x, y]: Pos) -> Reply<isize> {
    let signed = |n| {
        i16::try_from(n)
            .map(|i| i as u16 as u32)
            .map_err(|_| "屏幕坐标超出消息范围")
    };
    Ok((signed(x)? | signed(y)? << 16) as isize)
}
fn screen(root: H, mut pos: Pos) -> Reply<isize> {
    need(
        unsafe { ClientToScreen(root, pos.as_mut_ptr().cast()) } != 0,
        "无法换算滚动坐标",
    )?;
    pack_screen(pos)
}

// Bind the wheel to a surface seen at capture time. A replacement control
// at the same pixel, a resize, or an independent scroll expires the image.
#[derive(PartialEq)]
pub(crate) struct Snapshot {
    handle: H,
    id: i32,
    class: String,
    origin: isize,
    size: Pos,
    pid: u32,
    tid: u32,
    range: Option<Range>,
}
fn sample(h: H) -> Reply<Snapshot> {
    let mut pid = 0;
    let tid = unsafe { GetWindowThreadProcessId(h, &mut pid) };
    need(tid != 0 && pid != 0, "无法识别滚动窗口")?;
    let range = Range::read(h).ok();
    Ok(Snapshot {
        handle: h,
        id: unsafe { GetDlgCtrlID(h) },
        class: class(h)?,
        origin: screen(h, [0, 0])?,
        size: size(h)?,
        pid,
        tid,
        range,
    })
}
pub(crate) fn snapshot(s: &Session, root: H) -> Vec<Snapshot> {
    // Record visible geometry only. Ownership is checked against the job
    // and the project grant on the entire hit path before every wheel.
    unsafe extern "system" fn collect(h: H, data: H) -> i32 {
        let list = &mut *(data as *mut Vec<H>);
        if IsWindowVisible(h) != 0 {
            list.push(h);
        }
        (list.len() < 512) as i32
    }
    if s.check_control(root, root).is_err() {
        return Vec::new();
    }
    let mut handles = vec![root];
    unsafe {
        EnumChildWindows(root, collect, (&mut handles as *mut Vec<H>) as H);
    }
    handles.into_iter().filter_map(|h| sample(h).ok()).collect()
}

// Several office suites host a separate, same-job renderer under their frame.
// Only wheel events may use this path. Never relax click/type/drag ownership.
fn surface(s: &Session, v: &Observation, pos: Pos) -> Reply<H> {
    let mut h = v.root;
    s.check_control(v.root, v.root)?;
    for _ in 0..32 {
        let info = sample(h)?;
        need(v.scrollbars.contains(&info), "自绘控件与截图不一致")?;
        let pid = s
            .owner(h)
            .map_err(|_| "无法验证自绘控件属于本次作业和项目")?;
        need(
            pid == info.pid
                && unsafe {
                    GetAncestor(h, 2) == v.root
                        && IsWindowEnabled(h) != 0
                        // The guard enumerates the root on the named private desktop.
                        // Confirm the parent chain on this desktop for cross-process children.
                        && (h==v.root || GetAncestor(h,1)!=0)
                        && named(current(),&s.name)
                },
            "自绘控件的桌面、层级或状态变化",
        )?;
        if let Some(reason) = control_required(&info.class) {
            return Err(reason.into());
        }
        let [x, y] = local(v.root, h, pos)?;
        let next = unsafe { ChildWindowFromPointEx(h, x as u64 | ((y as u64) << 32), 5) };
        if next == h {
            need(
                unsafe { GetWindowLongW(h, -16) } & 0x00200000 == 0,
                "有原生滚动条时请省略 area",
            )?;
            return Ok(h);
        }
        need(next != 0, "无自绘目标")?;
        h = next;
    }
    Err("自绘嵌套深度超限".into())
}

impl Active {
    pub(super) fn scroll(&mut self, v: &Observation, a: &V) -> Answer {
        let mut sent = false;
        let result = self.scroll_checked(v, a, &mut sent);
        match result {
            Ok(answer) => Ok(Output::Text(answer)),
            Err(why) => {
                if why.contains("超时") {
                    self.paused = true;
                }
                Ok(Output::Invalid(json!({"dispatched":sent,"verified":false,
                    "phase":if sent{"readback"}else{"preflight"},"readbackError":why,
                    "hint":if sent{"请重新核对画面，勿重复滚动"}else{"未发送滚动，请核实目标和最新截图"}}).to_string()))
            }
        }
    }

    fn scroll_checked(&mut self, v: &Observation, a: &V, sent: &mut bool) -> Reply<V> {
        keys(a, &["window", "x", "y", "direction", "area"])?;
        need(
            self.app.is_some() && v.token.is_empty() && v.items.is_empty(),
            "请先取得隔离项目窗口的实际 PNG",
        )?;
        let up = match str_arg(a, "direction")? {
            "up" => true,
            "down" => false,
            _ => return Err("滚动方向只能为 up 或 down".into()),
        };
        let pos = point(a, "x", "y")?;
        if let Some(area) = a.get("area") {
            return self.visual_scroll(v, pos, region(area, pos, v.size)?, up, sent);
        }
        let target = hit(&self.s, v.root, pos)?;
        if let Some(reason) =
            control_required(&class(v.root)?).or_else(|| control_required(&target.class))
        {
            return Err(reason.into());
        }
        let sampled = sample(target.handle)?;
        need(
            v.scrollbars.contains(&sampled),
            "滚动目标与截图不一致，请重新核对",
        )?;
        let before = sampled.range.ok_or("目标未提供可核实的垂直滚动条")?;
        let lp = screen(v.root, pos)?;
        let current = || -> Reply<Range> {
            self.guard(v.root, Some(&v.siblings))?;
            need(
                size(v.root)? == v.size
                    && hit(&self.s, v.root, pos)? == target
                    && screen(v.root, pos)? == lp,
                "滚动目标、位置或尺寸已变化",
            )?;
            Range::read(target.handle)
        };
        need(current()? == before, "滚动位置已变化")?;
        if before.at_edge(up) {
            return Ok(json!({"dispatched":false,"verified":true,"atEdge":true,
                             "before":before.current,"after":before.current}));
        }
        self.wheel(v, target.handle, lp, up, sent)?;
        for delay in [0, 20, 40, 80, 120] {
            if delay > 0 {
                thread::sleep(Duration::from_millis(delay));
            }
            let after = current()?;
            if before.moved(after, up)? {
                return Ok(
                    json!({"dispatched":true,"verified":true,"atEdge":after.at_edge(up),
                                 "before":before.current,"after":after.current}),
                );
            }
        }
        Err("滚动消息已发送，未观察到位置变化".into())
    }
}

fn region(value: &V, [px, py]: Pos, [w, h]: Pos) -> Reply<[i32; 4]> {
    const BAD: &str = "自绘滚动区域无效";
    let values = value.as_array().filter(|a| a.len() == 4).ok_or(BAD)?;
    let mut result = [0; 4];
    for (out, input) in result.iter_mut().zip(values) {
        *out = input.as_u64().filter(|n| *n < 32768).ok_or(BAD)? as i32;
    }
    let [x, y, width, height] = result;
    need(
        (64..=1024).contains(&width)
            && (64..=512).contains(&height)
            && x + width <= w
            && y + height <= h
            && (x..x + width).contains(&px)
            && (y..y + height).contains(&py),
        BAD,
    )?;
    Ok(result)
}

use capture::Row;
fn detailed(rows: &[Row]) -> bool {
    rows.iter().collect::<std::collections::HashSet<_>>().len() >= 12
}
// Only accept a unique vertical translation, with at least half of the
// crop still visible. Include the opposite direction in ambiguity checks.
fn displacement(before: &[Row], after: &[Row], up: bool) -> Option<usize> {
    let n = before.len();
    if n != after.len() || !(64..=512).contains(&n) || !detailed(before) || !detailed(after) {
        return None;
    }
    let changed = before.iter().zip(after).filter(|(a, b)| a != b).count();
    if changed * 4 < n {
        return None;
    }
    let mut found = None;
    for dy in 1..=n / 2 {
        let overlap = n - dy;
        for (downward, a, b) in [
            (true, &before[..overlap], &after[dy..]),
            (false, &before[dy..], &after[..overlap]),
        ] {
            let errors = a
                .iter()
                .zip(b)
                .filter(|(a, b)| a != b)
                .take(overlap / 20 + 1)
                .count();
            if errors > overlap / 20 || !detailed(a) {
                continue;
            }
            if found.is_some() || downward != up {
                return None;
            }
            found = Some(dy);
        }
    }
    found
}
impl Active {
    fn wheel(&self, v: &Observation, target: H, lp: isize, up: bool, sent: &mut bool) -> Reply<()> {
        // WM_MOUSEWHEEL uses signed screen coordinates, unlike button events.
        let delta = if up { 120i16 } else { -120i16 };
        self.s.clipboard.input.store(true, Ordering::Relaxed);
        let delivery = self.mouse(v, target, 0x020a, (delta as u16 as usize) << 16, lp, sent);
        let checked = self.s.check();
        self.s.clipboard.input.store(false, Ordering::Relaxed);
        delivery?;
        checked?;
        Ok(())
    }
    fn visual_frame(&mut self, v: &Observation, area: [i32; 4]) -> Reply<capture::Frame> {
        self.guard(v.root, Some(&v.siblings))?;
        let pid = self.s.owner(v.root)?;
        let result = capture::frame(
            v.root,
            pid,
            self.s.desk,
            editor_area(&self.s, v.root, v.size),
            Some(area),
        );
        if result.is_err() {
            self.paused = true;
        }
        let frame = result?.ok_or("无法取得自绘画面")?;
        self.guard(v.root, Some(&v.siblings))?;
        need(size(v.root)? == v.size, "窗口尺寸变化")?;
        Ok(frame)
    }
    fn visual_scroll(
        &mut self,
        v: &Observation,
        pos: Pos,
        area: [i32; 4],
        up: bool,
        sent: &mut bool,
    ) -> Reply<V> {
        let root = v.root;
        let [x, y, w, h] = area;
        let lp = screen(root, pos)?;
        let target = surface(&self.s, v, pos)?;
        let check = |s: &Session| -> Reply<()> {
            for p in [
                pos,
                [x, y],
                [x + w - 1, y],
                [x, y + h - 1],
                [x + w - 1, y + h - 1],
                [x + w / 2, y + h / 2],
            ] {
                need(surface(s, v, p)? == target, "选区跨越多个控件")?;
            }
            need(screen(root, pos)? == lp, "窗口位置已变化")?;
            Ok(())
        };
        check(&self.s)?;
        let before = self.visual_frame(v, area)?;
        need(
            v.tiles
                .as_ref()
                .is_some_and(|t| t.matches(&before.tiles, area)),
            "截图已变化，请重新核对",
        )?;
        need(detailed(&before.rows), "图像特征不足，不发送输入")?;
        check(&self.s)?;
        self.s.clipboard.input.store(true, Ordering::Relaxed);
        let result = (|| -> Reply<()> {
            self.guard(root, Some(&v.siblings))?;
            need(
                surface(&self.s, v, pos)? == target && screen(root, pos)? == lp,
                "自绘目标变化",
            )?;
            let delta = if up { 120i16 } else { -120i16 };
            let recipient = if class(target)? == "_WwG" && class(root)? == "OpusApp" {
                // The document child in the tested Writer hierarchy paints
                // the text. Its containing view handles hover and wheel input.
                let view = || -> Reply<H> {
                    let mut h = target;
                    let renderer = self.s.owner(target)?;
                    for expected in ["_WwB", "_WwF", "OpusApp"] {
                        h = unsafe { GetAncestor(h, 1) };
                        need(
                            h != 0
                                && class(h)? == expected
                                && self.s.owner(h)? == renderer
                                && v.scrollbars.contains(&sample(h)?)
                                && unsafe { GetAncestor(h, 2) == root && IsWindowEnabled(h) != 0 },
                            "文字窗口层级已变化",
                        )?;
                    }
                    Ok(h)
                };
                let h = view()?;
                let [x, y] = local(root, h, pos)?;
                need(
                    unsafe { PostMessageW(h, 0x200, 0, ((y << 16) | x) as isize) } != 0,
                    "定位失败",
                )?;
                *sent = true;
                thread::sleep(Duration::from_millis(40));
                self.guard(root, Some(&v.siblings))?;
                need(
                    surface(&self.s, v, pos)? == target && view()? == h && screen(root, pos)? == lp,
                    "目标变化",
                )?;
                h
            } else {
                target
            };
            // A custom renderer may filter wheel events in its event loop.
            // Post once to the verified HWND and prove motion independently.
            need(
                unsafe { PostMessageW(recipient, 0x20a, (delta as u16 as usize) << 16, lp) } != 0,
                "滚动消息未入队",
            )?;
            *sent = true;
            self.s.check()?;
            Ok(())
        })();
        self.s.clipboard.input.store(false, Ordering::Relaxed);
        result?;
        for delay in [45, 120] {
            thread::sleep(Duration::from_millis(delay));
            let after = self.visual_frame(v, area)?;
            check(&self.s)?;
            if let Some(dy) = displacement(&before.rows, &after.rows, up) {
                return Ok(
                    json!({"dispatched":true,"verified":true,"proof":"pixels","distancePx":dy,"direction":if up{"up"}else{"down"}}),
                );
            }
            // A renderer may still be on the first animation frame. Read only.
        }
        Err("未确认预期方向上的唯一位移，请截图核对，勿重发".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn region_guards() {
        let check = |a| region(&a, [80, 80], [500, 500]);
        assert!(check(json!([10, 10, 100, 90])).is_ok());
        for v in [
            json!([0, 0, 80, 90]),
            json!([10, 10, 64, 64]),
            json!([0, 0, 100, 501]),
            json!([0, 0, 100, 90.1]),
            json!([-1, 0, 100, 90]),
            json!([1, 2]),
            json!(null),
        ] {
            assert!(check(v).is_err());
        }
    }
    #[test]
    fn visual_proof() {
        let rows: Vec<Row> = (0..180).map(|i| [i; 24]).collect();
        let a = &rows[..120];
        let b = &rows[27..147];
        assert_eq!(displacement(a, b, false), Some(27));
        assert_eq!(displacement(b, a, true), Some(27));
        assert_eq!(displacement(a, b, true), None);
        assert_eq!(displacement(a, a, false), None);
        assert_eq!(displacement(a, &[[4; 24]; 120], true), None);
        let cyc: Vec<Row> = (0..180).map(|i| [i % 19; 24]).collect();
        assert_eq!(displacement(&cyc[..120], &cyc[11..131], false), None);
    }
    #[test]
    fn signed_screen_coordinates() {
        assert_eq!(pack_screen([-1, -2]).unwrap() as u32, 0xfffeffff);
        assert_eq!(pack_screen([32767, -32768]).unwrap() as u32, 0x80007fff);
        assert!(pack_screen([-32769, 0]).is_err());
        assert!(pack_screen([0, 32768]).is_err());
    }
    #[test]
    fn scroll_proof() {
        let info = ScrollInfo {
            min: 0,
            max: 99,
            page: 10,
            pos: 0,
            ..Default::default()
        };
        let top = Range::from_info(info).unwrap();
        let end = Range::from_info(ScrollInfo { pos: 90, ..info }).unwrap();
        assert!(top.at_edge(true) && end.at_edge(false));
        assert!(top.moved(end, false).unwrap() && end.moved(top, true).unwrap());
        assert!(!top.moved(top, true).unwrap());
        assert!(top.moved(end, true).is_err());
        assert!(top.moved(Range { page: 1, ..end }, false).is_err());
        assert!(Range::from_info(ScrollInfo { pos: 91, ..info }).is_err());
        assert!(Range::from_info(ScrollInfo {
            page: u32::MAX,
            ..info
        })
        .is_err());
    }
}
