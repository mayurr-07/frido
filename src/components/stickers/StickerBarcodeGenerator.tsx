"use client";

import JsBarcode from "jsbarcode";
import { Barcode, Download, Printer, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";

type VendorOption = {
  vendorName: string;
  cmlNumber: string | null;
  isStandard: string | null;
  verificationStatus: string;
};

type Product = {
  sku: string;
  name: string;
  color: string;
  sizeLine: string;
  commonName: string;
  category: string;
  mrp: number | null;
  cmlNumber: string | null;
  isStandard: string | null;
  vendorOptions: VendorOption[];
};

type Calibration = { x: number; y: number; width: number; height: number; align: "flex-start" | "center" | "flex-end" };
type StickerConfig = {
  product: Product;
  commonName: string;
  sizeLine: string;
  mrp: string;
  vendor: string;
  standard: string;
  cml: string;
  month: string;
  batch: string;
  address: string;
  customerCare: string;
  helpline: string;
  email: string;
};

const DEFAULT_ADDRESS = "403/2, 4th Floor, Amar Tech Park, Patil Nagar, Balewadi, Pune, Maharashtra - 411045";
const CALIBRATION_KEY = "frido_bc_calib_v1";
const ADDRESS_KEY = "frido_sticker_addr_v1";
const DEFAULT_CALIBRATION: Calibration = { x: 0, y: 0, width: 72, height: 9.5, align: "center" };
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const inputClass = "w-full rounded-lg border border-[#DCDCD7] bg-white px-3 py-2 text-sm text-[#171717] outline-none focus:border-[#171717]";
const labelClass = "mb-1 block text-xs font-medium text-[#666666]";

function batchSuffix(sku: string, month: string) {
  const prefix = sku.split("-").slice(0, 2).join("-") || sku;
  const match = month.match(/([A-Za-z]{3})[- ]?(\d{2})/);
  const monthIndex = match ? months.findIndex((item) => item.toLowerCase() === match[1].toLowerCase()) : -1;
  const monthNumber = monthIndex >= 0 ? String(monthIndex + 1).padStart(2, "0") : "12";
  return `${prefix}-${monthNumber}${match?.[2] ?? "26"}`;
}

function currency(value: number | null) {
  return value === null ? "" : value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function hasCompliance(config: StickerConfig) {
  const cml = config.cml.trim();
  const standard = config.standard.trim();
  const cmlValue = cml.replace(/^(?:c\/ml|cm\/l)\s*[-:]?\s*/i, "");
  return Boolean(cmlValue && standard && !/^(?:nill|none|n\/a|na)$/i.test(cmlValue) && !/^(?:nill|none|n\/a|na)$/i.test(standard));
}

function StickerTable({ config, showBis }: { config: StickerConfig; showBis: boolean }) {
  const bis = showBis && hasCompliance(config);
  return (
    <table className={`sticker-generator-table${bis ? " has-compliance" : ""}`}>
      <tbody>
        <tr><td>Common Name</td><td>{config.commonName}</td></tr>
        <tr><td>Product Name</td><td>{config.product.name}</td></tr>
        <tr><td>Net Quantity</td><td className="sticker-qty">1 Pair (2 N)</td></tr>
        <tr><td>Colour</td><td>{config.product.color}</td></tr>
        <tr><td>Size/Dimensions</td><td>{config.sizeLine}</td></tr>
        <tr><td>Name of the Manufacturer</td><td>{config.vendor}</td></tr>
        {bis && <tr><td>{config.standard}<br />For Details of BIS Certification<br />Visit www.bis.gov.in</td><td><strong>{config.cml}</strong></td></tr>}
        <tr><td>Month / Year of Manufacturing</td><td>{config.month} ({config.batch})</td></tr>
        <tr><td>Packaged and Marketed by</td><td className="sticker-address">Arcatron Mobility Pvt Ltd<br />Address: {config.address}</td></tr>
        <tr><td>Country of Origin</td><td>India</td></tr>
        <tr><td>MRP</td><td>Rs. {config.mrp} (Inc. of all Taxes)</td></tr>
        <tr><td>Customer Care</td><td className="sticker-care">{config.customerCare} {config.address}<br />Helpline - {config.helpline} Email - {config.email}</td></tr>
      </tbody>
    </table>
  );
}

function ProductSearch({ label, value, onChange, onSelect, vendor, products, excludeSku }: {
  label: string; value: string; onChange: (value: string) => void; onSelect: (product: Product) => void; vendor: string; products: Product[]; excludeSku?: string;
}) {
  const [open, setOpen] = useState(false);
  const matches = useMemo(() => {
    const q = value.trim().toLocaleLowerCase();
    return products.filter((product) => product.sku !== excludeSku && (!vendor || product.vendorOptions.some((option) => option.vendorName === vendor)) &&
      (!q || `${product.sku} ${product.name} ${product.color}`.toLocaleLowerCase().includes(q))).slice(0, 35);
  }, [excludeSku, products, value, vendor]);
  return (
    <div className="relative">
      <label className={labelClass}>{label}</label>
      <input className={inputClass} value={value} onChange={(event) => onChange(event.target.value)} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 130)} placeholder="Search SKU, product name or colour" autoComplete="off" />
      {open && matches.length > 0 && <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-[#EAEAE7] bg-white p-1 shadow-lg">
        {matches.map((product) => <button key={product.sku} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { onSelect(product); setOpen(false); }} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-[#FAFAF8]">
          <span className="block text-xs font-semibold">{product.sku}</span><span className="block truncate text-[11px] text-[#666666]">{product.name} · {product.color} · {product.sizeLine}</span>
        </button>)}
      </div>}
    </div>
  );
}

function BarcodePreview({ sku, calibration }: { sku: string; calibration: Calibration }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    if (!svgRef.current || !sku) return;
    try {
      JsBarcode(svgRef.current, sku.replace(/[^\x20-\x7E]/g, ""), { format: "CODE128B", displayValue: false, margin: 12, width: 1.5, height: 80, background: "#ffffff", lineColor: "#000000" });
    } catch {
      svgRef.current.replaceChildren();
    }
  }, [sku]);
  const style = {
    "--barcode-x": `${calibration.x}mm`, "--barcode-y": `${calibration.y}mm`, "--barcode-width": `${calibration.width}%`, "--barcode-height": `${calibration.height}mm`, "--barcode-align": calibration.align,
  } as CSSProperties;
  return <div id="barcode-print-page" className="barcode-label-preview" style={style}>
    <div className="barcode-inner"><div className="barcode-heading">Sku Code: {sku}</div><div className="barcode-svg"><svg ref={svgRef} role="img" aria-label={`Code 128 B barcode for ${sku}`} /></div><div className="barcode-human-readable">{sku}</div></div>
  </div>;
}

export function StickerBarcodeGenerator() {
  const [products, setProducts] = useState<Product[]>([]);
  const [vendors, setVendors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [query1, setQuery1] = useState("");
  const [query2, setQuery2] = useState("");
  const [product1, setProduct1] = useState<Product | null>(null);
  const [product2, setProduct2] = useState<Product | null>(null);
  const [vendorFilter, setVendorFilter] = useState("");
  const [vendor1, setVendor1] = useState<VendorOption | null>(null);
  const [mode, setMode] = useState<"same" | "different">("same");
  const [includeBis, setIncludeBis] = useState(true);
  const [activeView, setActiveView] = useState<"price" | "barcode">("price");
  const [commonName, setCommonName] = useState("");
  const [sizeLine, setSizeLine] = useState("");
  const [mrp, setMrp] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [standard, setStandard] = useState("");
  const [cml, setCml] = useState("");
  const [manufacturingMonth, setManufacturingMonth] = useState(() => `${months[new Date().getMonth()]}-${String(new Date().getFullYear()).slice(-2)}`);
  const [batchOverride, setBatchOverride] = useState("");
  const [address, setAddress] = useState(DEFAULT_ADDRESS);
  const [customerCare, setCustomerCare] = useState("In case of consumer complaints, please contact customer care manager");
  const [helpline, setHelpline] = useState("1800 2030 777");
  const [email, setEmail] = useState("help@myfrido.com");
  const [calibration, setCalibration] = useState<Calibration>(DEFAULT_CALIBRATION);
  const [barcodeSku, setBarcodeSku] = useState("");
  const [stickerFit, setStickerFit] = useState({ scale: 1, marginBottom: 0 });
  const stickerInnerRef = useRef<HTMLDivElement | null>(null);
  const selectedSkusRef = useRef<{ p1: boolean; p2: boolean }>({ p1: false, p2: false });

  const chooseProduct1 = useCallback((product: Product) => {
    selectedSkusRef.current.p1 = true;
    setProduct1(product); setQuery1(product.sku); setBarcodeSku(product.sku);
    const option = product.vendorOptions[0] ?? null;
    setVendor1(option); setManufacturer(option?.vendorName ?? "");
    setStandard(option ? (option.isStandard ?? "") : (product.isStandard ?? ""));
    setCml(option ? (option.cmlNumber ? `C/ML-${option.cmlNumber}` : "") : (product.cmlNumber ?? ""));
    setCommonName(product.commonName); setSizeLine(product.sizeLine); setMrp(currency(product.mrp)); setBatchOverride("");
  }, []);
  const chooseProduct2 = useCallback((product: Product) => {
    selectedSkusRef.current.p2 = true;
    setProduct2(product); setQuery2(product.sku);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoading(true);
        setLoadError("");
        try {
          const searches = [...new Set([query1.trim(), query2.trim()].filter(Boolean))];
          if (!searches.length) searches.push("");
          const responses = await Promise.all(searches.map(async (search) => {
            const params = new URLSearchParams();
            if (search) params.set("q", search);
            if (vendorFilter) params.set("vendor", vendorFilter);
            const response = await fetch(`/api/sticker-generator/products?${params.toString()}`, { cache: "no-store" });
            const data = await response.json() as { products?: Product[]; vendors?: string[]; error?: string };
            if (!response.ok) throw new Error(data.error ?? "Could not load products");
            return data;
          }));
          if (cancelled) return;
          const unique = new Map<string, Product>();
          for (const data of responses) for (const product of data.products ?? []) unique.set(product.sku, product);
          const nextProducts = [...unique.values()];
          setProducts(nextProducts);
          setVendors([...new Set(responses.flatMap((data) => data.vendors ?? []))].sort((a, b) => a.localeCompare(b)));
          if (!selectedSkusRef.current.p1 && nextProducts.length > 0) chooseProduct1(nextProducts[0]);
          if (!selectedSkusRef.current.p2 && nextProducts.length > 1) chooseProduct2(nextProducts[1]);
        } catch (error) {
          if (!cancelled) setLoadError(error instanceof Error ? error.message : "Could not load products");
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [chooseProduct1, chooseProduct2, query1, query2, vendorFilter]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      try {
        const savedAddress = localStorage.getItem(ADDRESS_KEY);
        if (savedAddress) setAddress(savedAddress);
        const saved = JSON.parse(localStorage.getItem(CALIBRATION_KEY) ?? "null") as Partial<Calibration> | null;
        if (saved) setCalibration({
          x: Number.isFinite(Number(saved.x)) ? Number(saved.x) : DEFAULT_CALIBRATION.x,
          y: Number.isFinite(Number(saved.y)) ? Number(saved.y) : DEFAULT_CALIBRATION.y,
          width: Number.isFinite(Number(saved.width)) ? Number(saved.width) : DEFAULT_CALIBRATION.width,
          height: Number.isFinite(Number(saved.height)) ? Number(saved.height) : DEFAULT_CALIBRATION.height,
          align: ["flex-start", "center", "flex-end"].includes(saved.align ?? "") ? saved.align as Calibration["align"] : DEFAULT_CALIBRATION.align,
        });
      } catch { /* Browser storage is optional. */ }
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const selectVendor = (option: VendorOption) => {
    setVendor1(option); setManufacturer(option.vendorName); setStandard(option.isStandard ?? ""); setCml(option.cmlNumber ? `C/ML-${option.cmlNumber}` : "");
  };
  const updateCalibration = (key: keyof Omit<Calibration, "align">, value: number) => {
    const next = { ...calibration, [key]: value };
    setCalibration(next);
    try { localStorage.setItem(CALIBRATION_KEY, JSON.stringify(next)); } catch { /* Browser storage is optional. */ }
  };

  const configFor = (product: Product, alt = false): StickerConfig => {
    const option = alt ? product.vendorOptions[0] : vendor1;
    const altCml = option?.cmlNumber ? `C/ML-${option.cmlNumber}` : "";
    return {
      product,
      commonName: alt ? product.commonName : commonName,
      sizeLine: alt ? product.sizeLine : sizeLine,
      mrp: alt ? currency(product.mrp) : mrp,
      vendor: alt ? (option?.vendorName ?? "") : manufacturer,
      standard: alt ? (option ? (option.isStandard ?? "") : (product.isStandard ?? "")) : standard,
      cml: alt ? (option ? altCml : (product.cmlNumber ?? "")) : cml,
      month: manufacturingMonth,
      batch: alt ? batchSuffix(product.sku, manufacturingMonth) : (batchOverride || batchSuffix(product.sku, manufacturingMonth)),
      address, customerCare, helpline, email,
    };
  };
  const primaryConfig = product1 ? configFor(product1) : null;
  const secondaryProduct = mode === "same" ? product1 : product2;
  const secondaryConfig = secondaryProduct ? (mode === "same" ? primaryConfig : configFor(secondaryProduct, true)) : null;
  const activeBarcodeSku = (barcodeSku.trim() || product1?.sku || "").toUpperCase();

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const actualHeight = stickerInnerRef.current?.scrollHeight ?? 0;
      const scale = actualHeight > 542 ? Math.max(0.78, 542 / actualHeight) : 1;
      const marginBottom = actualHeight > 542 ? Math.round(actualHeight * (scale - 1)) : 0;
      setStickerFit((current) => current.scale === scale && current.marginBottom === marginBottom ? current : { scale, marginBottom });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [product1, product2, mode, commonName, sizeLine, mrp, manufacturer, standard, cml, manufacturingMonth, batchOverride, address, customerCare, helpline, email, includeBis, activeView]);

  const exportSnapshot = () => {
    const stickerPage = document.getElementById("sticker-print-page");
    const stickerMarkup = stickerPage?.innerHTML ?? "";
    const complianceClass = stickerPage?.classList.contains("sheet-has-compliance") ? " sheet-has-compliance" : "";
    const barcodeMarkup = document.getElementById("barcode-print-page")?.outerHTML ?? "";
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Frido sticker and barcode labels</title><style>
      @page sticker{size:4in 6in;margin:0}@page barcode{size:75mm 26mm;margin:0}*{box-sizing:border-box}body{margin:0;color:#000;font-family:Arial,sans-serif}.sheet{page:sticker;width:4in;height:6in;padding:.06in .22in;display:flex;flex-direction:column;justify-content:center;overflow:hidden}.sticker-sheet-inner{width:100%;display:flex;flex-direction:column;gap:.34in;transform-origin:top center}.sheet-has-compliance .sticker-sheet-inner{gap:.14in}.sticker-generator-table{width:100%;border-collapse:collapse;table-layout:fixed;border:1px solid #000}.sticker-generator-table td{border:1px solid #000;padding:2px 4px;font:600 7.5pt/1.13 Arial,sans-serif;vertical-align:middle;overflow-wrap:anywhere}.sticker-generator-table td:first-child{width:34%}.sticker-generator-table td:nth-child(2){width:66%}.sticker-qty{text-align:center;padding:10px 4px!important;font-size:8.5pt!important}.has-compliance td{padding:1.5px 4px}.sticker-address{font-size:7.2pt!important}.sticker-care{font-size:6.4pt!important}.barcode-label-preview{page:barcode;width:75mm;height:26mm;padding:2mm 3.5mm;display:flex;flex-direction:column;justify-content:center;align-items:center;font-family:monospace;overflow:hidden}.barcode-inner{width:72%;display:flex;flex-direction:column;align-items:center;gap:.7mm}.barcode-heading{width:100%;font-size:7.2pt;font-weight:bold}.barcode-svg{width:100%;height:9.5mm}.barcode-svg svg{width:100%;height:100%}.barcode-human-readable{font-size:11.5pt;font-weight:bold;letter-spacing:.8px}.page-break{page:barcode;width:75mm;height:26mm;break-before:page}</style></head><body><main class="sheet${complianceClass}">${stickerMarkup}</main><div class="page-break">${barcodeMarkup}</div></body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "Frido_Label_Snapshot.html"; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const print = (view: "price" | "barcode") => {
    setActiveView(view);
    document.body.classList.remove("print-sticker-generator", "print-barcode-generator");
    document.body.classList.add(view === "price" ? "print-sticker-generator" : "print-barcode-generator");
    let style = document.getElementById("sticker-generator-page-size") as HTMLStyleElement | null;
    if (!style) { style = document.createElement("style"); style.id = "sticker-generator-page-size"; document.head.appendChild(style); }
    style.textContent = `@page { size: ${view === "price" ? "4in 6in" : "75mm 26mm"}; margin: 0; }`;
    window.setTimeout(() => window.print(), 80);
  };
  useEffect(() => {
    const done = () => document.body.classList.remove("print-sticker-generator", "print-barcode-generator");
    window.addEventListener("afterprint", done);
    return () => window.removeEventListener("afterprint", done);
  }, []);

  if (loadError && !products.length) return <div className="rounded-2xl border border-[#EAEAE7] bg-white p-8"><h1 className="text-xl font-semibold">Sticker &amp; Barcode Generator</h1><p className="mt-3 text-sm text-[#666666]">{loadError}</p></div>;

  return <section className="sticker-gen-root space-y-5">
    <div className="sticker-gen-topbar flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-xs font-semibold tracking-wide text-[#929292] uppercase">Printing tools</p><h1 className="mt-1 text-2xl font-semibold tracking-tight">Sticker &amp; Barcode Generator</h1><p className="mt-1 text-sm text-[#666666]">4 × 6 inch price stickers and 75 × 26 mm Code 128 B labels.</p></div>
      <div className="flex flex-wrap gap-2"><button onClick={exportSnapshot} type="button" disabled={!product1 || (mode === "different" && (!product2 || product1.sku === product2.sku))} className="inline-flex items-center gap-2 rounded-lg border border-[#DCDCD7] bg-white px-3 py-2 text-sm font-medium"><Download className="h-4 w-4" /> Export offline snapshot</button><button onClick={() => print(activeView)} type="button" disabled={!product1 || (activeView === "price" && mode === "different" && (!product2 || product1.sku === product2.sku))} className="inline-flex items-center gap-2 rounded-lg bg-[#171717] px-3 py-2 text-sm font-semibold text-white"><Printer className="h-4 w-4" /> Print {activeView === "price" ? "4 × 6" : "75 × 26"}</button></div>
    </div>
    {loadError && <p className="rounded-lg bg-[#FDECEC] p-3 text-sm text-[#9B2C2C]">{loadError}</p>}
    <p className="sticker-gen-topbar rounded-lg border border-[#EAEAE7] bg-white px-3 py-2 text-xs text-[#666666]"><strong className="text-[#171717]">TSC TH340:</strong> price stickers — 4 × 6 in, portrait, margins none, one page; barcode labels — 75 × 26 mm, portrait, margins none, 100% scale.</p>
    <div className="grid gap-5 xl:grid-cols-[minmax(340px,460px)_1fr]">
      <div className="sticker-gen-controls space-y-4">
        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
          <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">Product selection</h2><span className="text-xs text-[#929292]">{loading ? "Loading…" : `${products.length} results`}</span></div>
          <label className={labelClass}>Filter by vendor</label><select className={`${inputClass} mb-4`} value={vendorFilter} onChange={(event) => { selectedSkusRef.current = { p1: false, p2: false }; setVendorFilter(event.target.value); setQuery1(""); setQuery2(""); setProduct1(null); setProduct2(null); setVendor1(null); }}><option value="">All vendors</option>{vendors.map((vendor) => <option key={vendor}>{vendor}</option>)}</select>
          <ProductSearch label="Sticker 1 SKU" value={query1} onChange={setQuery1} onSelect={chooseProduct1} vendor={vendorFilter} products={products} />
          <div className="mt-4 flex flex-wrap gap-2"><button type="button" onClick={() => setMode("same")} className={`rounded-lg px-3 py-2 text-xs font-semibold ${mode === "same" ? "bg-[#171717] text-white" : "border border-[#DCDCD7] bg-white"}`}>Same SKU × 2</button><button type="button" onClick={() => setMode("different")} className={`rounded-lg px-3 py-2 text-xs font-semibold ${mode === "different" ? "bg-[#171717] text-white" : "border border-[#DCDCD7] bg-white"}`}>Two different SKUs</button></div>
          {mode === "different" && <div className="mt-4"><ProductSearch label="Sticker 2 SKU" value={query2} onChange={setQuery2} onSelect={chooseProduct2} vendor={vendorFilter} products={products} excludeSku={product1?.sku} /></div>}
          {vendor1 && product1 && product1.vendorOptions.length > 1 && <div className="mt-4"><p className={labelClass}>Available vendors / CM-L for {product1.sku}</p><div className="flex flex-wrap gap-2">{product1.vendorOptions.map((option) => <button key={`${option.vendorName}-${option.cmlNumber}`} type="button" onClick={() => selectVendor(option)} className={`rounded-full border px-3 py-1.5 text-xs ${vendor1 === option ? "border-[#171717] bg-[#171717] text-white" : "border-[#DCDCD7] bg-white"}`}>{option.vendorName} ({option.cmlNumber ?? "No CM/L"}){option.verificationStatus !== "verified" ? " · Verify" : ""}</button>)}</div></div>}
          {product1 && <div className="mt-4 rounded-lg bg-[#FAFAF8] p-3 text-xs text-[#666666]"><strong className="text-[#171717]">{product1.sku}</strong><br />{product1.name} · {product1.color || "Colour not in item master"}</div>}
        </div>

        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
          <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">Sticker details</h2><div className="flex gap-1 rounded-lg bg-[#F5F5F2] p-1"><button type="button" onClick={() => setIncludeBis(true)} className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${includeBis ? "bg-white shadow-sm" : "text-[#666666]"}`}>With BIS / CM-L</button><button type="button" onClick={() => setIncludeBis(false)} className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${!includeBis ? "bg-white shadow-sm" : "text-[#666666]"}`}>Without</button></div></div>
          <div className="grid grid-cols-2 gap-3"><label><span className={labelClass}>Common name</span><input className={inputClass} value={commonName} onChange={(event) => setCommonName(event.target.value)} /></label><label><span className={labelClass}>Size / dimensions</span><input className={inputClass} value={sizeLine} onChange={(event) => setSizeLine(event.target.value)} /></label><label><span className={labelClass}>MRP (₹)</span><input className={inputClass} value={mrp} onChange={(event) => setMrp(event.target.value)} inputMode="decimal" /></label><label><span className={labelClass}>Manufacturing month / year</span><input className={inputClass} value={manufacturingMonth} onChange={(event) => setManufacturingMonth(event.target.value)} placeholder="Dec-26" /></label><label><span className={labelClass}>Manufacturer</span><input className={inputClass} value={manufacturer} onChange={(event) => setManufacturer(event.target.value)} /></label><label><span className={labelClass}>Batch suffix</span><input className={inputClass} value={batchOverride || (product1 ? batchSuffix(product1.sku, manufacturingMonth) : "")} onChange={(event) => setBatchOverride(event.target.value)} /></label>
            <label><span className={labelClass}>BIS standard</span><input className={inputClass} value={standard} onChange={(event) => setStandard(event.target.value)} /></label><label><span className={labelClass}>CM/L number</span><input className={inputClass} value={cml} onChange={(event) => setCml(event.target.value)} /></label>
            <label className="col-span-2"><span className={labelClass}>Manufacturer / marketer address</span><input className={inputClass} value={address} onChange={(event) => { setAddress(event.target.value); try { localStorage.setItem(ADDRESS_KEY, event.target.value); } catch { /* Browser storage is optional. */ } }} /></label>
            <label className="col-span-2"><span className={labelClass}>Customer care text</span><input className={inputClass} value={customerCare} onChange={(event) => setCustomerCare(event.target.value)} /></label><label><span className={labelClass}>Helpline</span><input className={inputClass} value={helpline} onChange={(event) => setHelpline(event.target.value)} /></label><label><span className={labelClass}>Email</span><input className={inputClass} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          </div>
        </div>

        <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center gap-2"><Barcode className="h-4 w-4" /><h2 className="font-semibold">75 × 26 mm barcode</h2></div>
          <label><span className={labelClass}>SKU encoded as Code 128 B</span><input className={inputClass} value={barcodeSku} onChange={(event) => setBarcodeSku(event.target.value)} placeholder={product1?.sku ?? "Select a product"} /></label>
          <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">{([ ["x", "X offset", -15, 15, 0.5, "mm"], ["y", "Y offset", -8, 8, 0.5, "mm"], ["width", "Barcode width", 45, 100, 1, "%"], ["height", "Barcode height", 6, 14, 0.5, "mm"] ] as const).map(([key, label, min, max, step, unit]) => <label key={key} className="text-xs text-[#666666]">{label} <strong className="float-right text-[#171717]">{calibration[key]}{unit}</strong><input aria-label={label} type="range" className="mt-1 w-full accent-[#171717]" min={min} max={max} step={step} value={calibration[key]} onChange={(event) => updateCalibration(key, Number(event.target.value))} /></label>)}</div>
          <div className="mt-3 grid grid-cols-3 gap-2">{([ ["flex-start", "Left"], ["center", "Center"], ["flex-end", "Right"] ] as const).map(([align, label]) => <button key={align} type="button" onClick={() => { const next = { ...calibration, align }; setCalibration(next); try { localStorage.setItem(CALIBRATION_KEY, JSON.stringify(next)); } catch { /* Browser storage is optional. */ } }} className={`rounded-md border px-2 py-1.5 text-xs font-semibold ${calibration.align === align ? "border-[#171717] bg-[#171717] text-white" : "border-[#DCDCD7]"}`}>{label}</button>)}</div>
          <button type="button" onClick={() => { setCalibration(DEFAULT_CALIBRATION); try { localStorage.setItem(CALIBRATION_KEY, JSON.stringify(DEFAULT_CALIBRATION)); } catch { /* Browser storage is optional. */ } }} className="mt-3 inline-flex items-center gap-1 text-xs text-[#666666]"><RotateCcw className="h-3.5 w-3.5" /> Reset calibration</button>
        </div>
      </div>

      <div className="sticker-preview-card rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-semibold">Live preview</h2><p className="mt-1 text-xs text-[#666666]">{activeView === "price" ? "4 × 6 inch sheet · two stickers" : "75 × 26 mm barcode label"}</p></div><div className="flex rounded-lg bg-[#F5F5F2] p-1"><button type="button" onClick={() => setActiveView("price")} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${activeView === "price" ? "bg-white shadow-sm" : "text-[#666666]"}`}>Price stickers</button><button type="button" onClick={() => setActiveView("barcode")} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${activeView === "barcode" ? "bg-white shadow-sm" : "text-[#666666]"}`}>Barcode</button></div></div>
        <div className="sticker-preview-canvas flex min-h-[650px] items-center justify-center overflow-auto rounded-xl bg-[#F5F5F2] p-4">
          <div className={activeView === "price" ? "contents" : "preview-hidden"}><div id="sticker-print-page" className={`sticker-generator-sheet${primaryConfig && secondaryConfig && [primaryConfig, secondaryConfig].some(hasCompliance) && includeBis ? " sheet-has-compliance" : ""}`}><div ref={stickerInnerRef} className="sticker-sheet-inner" style={{ transform: `scaleY(${stickerFit.scale.toFixed(4)})`, marginBottom: `${stickerFit.marginBottom}px` }}>{primaryConfig && <StickerTable config={primaryConfig} showBis={includeBis} />}{secondaryConfig && <StickerTable config={secondaryConfig} showBis={includeBis} />}</div></div></div>
          <div className={activeView === "barcode" ? "contents" : "preview-hidden"}><BarcodePreview sku={activeBarcodeSku} calibration={calibration} /></div>
        </div>
        <div className="mt-3 flex items-center justify-between text-xs text-[#929292]"><span>{mode === "same" ? `${product1?.sku ?? "Select product"} × 2` : `${product1?.sku ?? "Select product"} + ${product2?.sku ?? "Select product"}`}</span><span>{includeBis ? "BIS row shown when source values exist" : "BIS / CM-L hidden"}</span></div>
      </div>
    </div>
  </section>;
}
