// Target only the already verified fixture HWND. No screen or monitor capture.
use std::{
    thread::sleep,
    time::{Duration, Instant},
};
use windows::{
    core::{factory, Error, Interface, Result},
    Graphics::{
        Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession},
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
    },
    Win32::{
        Foundation::{E_FAIL, HWND},
        Graphics::{
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::*,
            Dwm::*,
            Dxgi::IDXGIDevice,
        },
        System::WinRT::{
            Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
            Graphics::Capture::IGraphicsCaptureItemInterop,
            RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED,
        },
    },
};
pub unsafe fn thumbnail(dst: isize, w: isize) -> Result<()> {
    let id = DwmRegisterThumbnail(HWND(dst as _), HWND(w as _))?;
    println!("DWM thumbnail source {:?}", DwmQueryThumbnailSourceSize(id));
    DwmUnregisterThumbnail(id)
}
struct Runtime;
impl Drop for Runtime {
    fn drop(&mut self) {
        unsafe {
            RoUninitialize();
        }
    }
}
pub unsafe fn grab(w: isize, web: bool) -> Result<Vec<u32>> {
    RoInitialize(RO_INIT_MULTITHREADED)?;
    let _rt = Runtime;
    if !GraphicsCaptureSession::IsSupported()? {
        return Err(Error::new(E_FAIL, "unsupported session"));
    }
    let api: IGraphicsCaptureItemInterop = factory::<GraphicsCaptureItem, _>()?;
    let item: GraphicsCaptureItem = api.CreateForWindow(HWND(w as _))?;
    let mut size = item.Size()?;
    println!("WGC dimensions {} x {}", size.Width, size.Height);
    if size.Width == 0 && size.Height == 0 {
        size.Width = if web { 640 } else { 128 };
        size.Height = if web { 360 } else { 32 };
    }
    if size.Width < 128 || size.Height < 32 || size.Width > 2048 || size.Height > 2048 {
        return Err(Error::new(E_FAIL, "unexpected fixture size"));
    }
    let (mut dev, mut ctx) = (None, None);
    for kind in [D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP] {
        if D3D11CreateDevice(
            None,
            kind,
            Default::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut dev),
            None,
            Some(&mut ctx),
        )
        .is_ok()
        {
            break;
        }
    }
    let dev = dev.ok_or_else(|| Error::new(E_FAIL, "no D3D device"))?;
    let ctx = ctx.ok_or_else(|| Error::new(E_FAIL, "no D3D context"))?;
    let device: IDirect3DDevice =
        CreateDirect3D11DeviceFromDXGIDevice(&dev.cast::<IDXGIDevice>()?)?.cast()?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &device,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        2,
        size,
    )?;
    let session = pool.CreateCaptureSession(&item)?;
    session.StartCapture()?;
    let deadline = Instant::now() + Duration::from_millis(1200);
    let result = (|| {
        while Instant::now() < deadline {
            crate::probe::pump();
            if let Ok(frame) = pool.TryGetNextFrame() {
                let actual = frame.ContentSize()?;
                if actual.Width < 128 || actual.Height < 32 {
                    frame.Close()?;
                    continue;
                }
                let access: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
                let source: ID3D11Texture2D = access.GetInterface()?;
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                source.GetDesc(&mut desc);
                if desc.Width < 128
                    || desc.Height < 32
                    || desc.Format
                        != windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM
                {
                    return Err(Error::new(E_FAIL, "unexpected texture"));
                }
                desc.Usage = D3D11_USAGE_STAGING;
                desc.BindFlags = 0;
                desc.MiscFlags = 0;
                desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
                let mut target = None;
                dev.CreateTexture2D(&desc, None, Some(&mut target))?;
                let target = target.unwrap();
                ctx.CopyResource(&target, &source);
                let mut map = D3D11_MAPPED_SUBRESOURCE::default();
                ctx.Map(&target, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
                let mut px = Vec::with_capacity(4096);
                for y in 0..32 {
                    let p = map.pData.cast::<u8>().add(y * map.RowPitch as usize);
                    for x in 0..128 {
                        let q = p.add(x * 4);
                        px.push(u32::from_le_bytes([*q.add(2), *q.add(1), *q, 0]));
                    }
                }
                ctx.Unmap(&target, 0);
                frame.Close()?;
                return Ok(px);
            }
            sleep(Duration::from_millis(15));
        }
        Err(Error::new(E_FAIL, "no Windows Graphics Capture frame"))
    })();
    session.Close()?;
    pool.Close()?;
    result
}
