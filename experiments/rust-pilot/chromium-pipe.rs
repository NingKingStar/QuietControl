// Standard fd 3/4 transport for a new Chromium child. No TCP listener.
// Keep the attribute list, descriptor table and handle array alive during CreateProcessW.
#[link(name = "kernel32")]
extern "system" {
    fn InitializeProcThreadAttributeList(list: H, n: u32, flags: u32, size: &mut usize) -> i32;
    fn UpdateProcThreadAttribute(
        list: H,
        flags: u32,
        attribute: usize,
        value: H,
        size: usize,
        old: H,
        used: H,
    ) -> i32;
    fn DeleteProcThreadAttributeList(list: H);
}

fn descriptors(read: H, write: H) -> Vec<u8> {
    let mut table = 5u32.to_le_bytes().to_vec();
    table.extend([0, 0, 0, 9, 9]); // FOPEN | FPIPE
    for h in [-1, -1, -1, read, write] {
        table.extend(h.to_le_bytes());
    }
    table
}

#[repr(C)]
struct Extended {
    start: Startup,
    attributes: H,
}

unsafe fn with_chromium_pipes<T>(
    mut start: Startup,
    read: H,
    write: H,
    launch: impl FnOnce(&Startup) -> T,
) -> io::Result<T> {
    let mut inherited = [read, write];
    let mut bytes = 0;
    InitializeProcThreadAttributeList(0, 1, 0, &mut bytes);
    if !(1..=4096).contains(&bytes) {
        return Err(io::Error::last_os_error());
    }
    let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
    let attrs = storage.as_mut_ptr() as H;
    if InitializeProcThreadAttributeList(attrs, 1, 0, &mut bytes) == 0 {
        return Err(io::Error::last_os_error());
    }
    struct Guard(H);
    impl Drop for Guard {
        fn drop(&mut self) {
            unsafe { DeleteProcThreadAttributeList(self.0) }
        }
    }
    let _guard = Guard(attrs);
    if UpdateProcThreadAttribute(
        attrs,
        0,
        0x20002,
        inherited.as_mut_ptr() as H,
        size_of::<[H; 2]>(),
        0,
        0,
    ) == 0
    {
        return Err(io::Error::last_os_error());
    }
    let mut crt = descriptors(read, write);
    start.size = size_of::<Extended>() as u32;
    start.length = crt.len() as u16;
    start.extra = crt.as_mut_ptr() as H;
    let extended = Extended {
        start,
        attributes: attrs,
    };
    Ok(launch(&extended.start))
}
