"use client";

import JsBarcode from "jsbarcode";
import Link from "next/link";
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Layers,
  LayoutGrid,
  List as ListIcon,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { PrintPortal } from "@/components/shared/PrintPortal";
import type { CatalogCategoryFilter, ProductDataStatus, ProductStatusFilter } from "@/lib/productCategories";
import {
  buildCategoryChips,
  clampBatchQuantity,
  expandBatchLabelCopies,
  paginateBatchPriceSheets,
  removeBatchQueueItem,
  setBatchQueueQuantity,
  upsertBatchQueueItem,
  type BatchLabelEntry,
} from "@/lib/stickerGeneratorBatch";
import type { CategoryCounts, StatusCounts } from "@/server/stickerGeneratorCatalog";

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
  size: string;
  sizeLine: string;
  commonName: string;
  category: string;
  canonicalCategory: string | null;
  isUncategorized: boolean;
  categoryReason: string | null;
  scanIdentifier: string | null;
  mrp: number | null;
  cmlNumber: string | null;
  isStandard: string | null;
  isValid: boolean;
  validationIssues: string[];
  dataStatus: ProductDataStatus;
  statusIssues: string[];
  stickerCount: number;
  linkedStickerIdentifier: string | null;
  vendorOptions: VendorOption[];
};

type Calibration = {
  x: number;
  y: number;
  width: number;
  height: number;
  align: "flex-start" | "center" | "flex-end";
};

type StickerConfig = {
  product: Pick<Product, "sku" | "name" | "color" | "sizeLine" | "commonName" | "mrp" | "cmlNumber" | "isStandard" | "vendorOptions">;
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

const DEFAULT_ADDRESS =
  "403/2, 4th Floor, Amar Tech Park, Patil Nagar, Balewadi, Pune, Maharashtra - 411045";
const CALIBRATION_KEY = "frido_bc_calib_v1";
const ADDRESS_KEY = "frido_sticker_addr_v1";
const DEFAULT_CALIBRATION: Calibration = {
  x: 0,
  y: 0,
  width: 72,
  height: 9.5,
  align: "center",
};
const DEFAULT_CATEGORY_COUNTS: CategoryCounts = {
  all: 0,
  Slippers: 0,
  Sandals: 0,
  Shoes: 0,
  Sneakers: 0,
  Slides: 0,
  uncategorized: 0,
};
const DEFAULT_STATUS_COUNTS: StatusCounts = {
  all: 0,
  complete: 0,
  needs_attention: 0,
  uncategorized: 0,
  missing_compliance: 0,
  missing_mrp: 0,
  invalid: 0,
};

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const inputClass =
  "w-full rounded-lg border border-[#DCDCD7] bg-white px-3 py-2 text-sm text-[#171717] outline-none focus:border-[#171717]";
const labelClass = "mb-1 block text-xs font-medium text-[#666666]";

function batchSuffix(sku: string, month: string) {
  const prefix = sku.split("-").slice(0, 2).join("-") || sku;
  const match = month.match(/([A-Za-z]{3})[- ]?(\d{2})/);
  const monthIndex = match
    ? months.findIndex((item) => item.toLowerCase() === match[1].toLowerCase())
    : -1;
  const monthNumber = monthIndex >= 0 ? String(monthIndex + 1).padStart(2, "0") : "12";
  return `${prefix}-${monthNumber}${match?.[2] ?? "26"}`;
}

function currency(value: number | null) {
  return value === null
    ? ""
    : value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function hasCompliance(config: StickerConfig) {
  const cml = config.cml.trim();
  const standard = config.standard.trim();
  const cmlValue = cml.replace(/^(?:c\/ml|cm\/l)\s*[-:]?\s*/i, "");
  return Boolean(
    cmlValue &&
      standard &&
      !/^(?:nill|none|n\/a|na|0)$/i.test(cmlValue) &&
      !/^(?:nill|none|n\/a|na|0)$/i.test(standard)
  );
}

function StickerTable({ config, showBis }: { config: StickerConfig; showBis: boolean }) {
  const bis = showBis && hasCompliance(config);
  return (
    <table className={`sticker-generator-table${bis ? " has-compliance" : ""}`}>
      <tbody>
        <tr>
          <td>Common Name</td>
          <td>{config.commonName}</td>
        </tr>
        <tr>
          <td>Product Name</td>
          <td>{config.product.name}</td>
        </tr>
        <tr>
          <td>Net Quantity</td>
          <td className="sticker-qty">1 Pair (2 N)</td>
        </tr>
        <tr>
          <td>Colour</td>
          <td>{config.product.color}</td>
        </tr>
        <tr>
          <td>Size/Dimensions</td>
          <td>{config.sizeLine}</td>
        </tr>
        <tr>
          <td>Name of the Manufacturer</td>
          <td>{config.vendor}</td>
        </tr>
        {bis && (
          <tr>
            <td>
              {config.standard}
              <br />
              For Details of BIS Certification
              <br />
              Visit www.bis.gov.in
            </td>
            <td>
              <strong>{config.cml}</strong>
            </td>
          </tr>
        )}
        <tr>
          <td>Month / Year of Manufacturing</td>
          <td>
            {config.month} ({config.batch})
          </td>
        </tr>
        <tr>
          <td>Packaged and Marketed by</td>
          <td className="sticker-address">
            Arcatron Mobility Pvt Ltd
            <br />
            Address: {config.address}
          </td>
        </tr>
        <tr>
          <td>Country of Origin</td>
          <td>India</td>
        </tr>
        <tr>
          <td>MRP</td>
          <td>Rs. {config.mrp} (Inc. of all Taxes)</td>
        </tr>
        <tr>
          <td>Customer Care</td>
          <td className="sticker-care">
            {config.customerCare} {config.address}
            <br />
            Helpline - {config.helpline} Email - {config.email}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

function ProductSearch({
  label,
  value,
  onChange,
  onSelect,
  vendor,
  products,
  excludeSku,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSelect: (product: Product) => void;
  vendor: string;
  products: Product[];
  excludeSku?: string;
}) {
  const [open, setOpen] = useState(false);
  const matches = useMemo(() => {
    const q = value.trim().toLocaleLowerCase();
    return products
      .filter(
        (product) =>
          product.sku !== excludeSku &&
          (!vendor || product.vendorOptions.some((option) => option.vendorName === vendor)) &&
          (!q ||
            `${product.sku} ${product.name} ${product.color} ${product.scanIdentifier ?? ""}`
              .toLocaleLowerCase()
              .includes(q))
      )
      .slice(0, 35);
  }, [excludeSku, products, value, vendor]);

  return (
    <div className="relative">
      <label className={labelClass}>{label}</label>
      <input
        className={inputClass}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 130)}
        placeholder="Search SKU, product name, colour or barcode"
        autoComplete="off"
      />
      {open && matches.length > 0 && (
        <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-[#EAEAE7] bg-white p-1 shadow-lg">
          {matches.map((product) => (
            <button
              key={product.sku}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                onSelect(product);
                setOpen(false);
              }}
              className="block w-full rounded-lg px-3 py-2 text-left hover:bg-[#FAFAF8]"
            >
              <span className="block text-xs font-semibold">{product.sku}</span>
              <span className="block truncate text-[11px] text-[#666666]">
                {product.name} · {product.color} · {product.sizeLine}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function BarcodePreview({
  sku,
  calibration,
  id = "barcode-print-page",
  className = "barcode-label-preview",
}: {
  sku: string;
  calibration: Calibration;
  id?: string;
  className?: string;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    if (!svgRef.current || !sku) return;
    try {
      JsBarcode(svgRef.current, sku.replace(/[^\x20-\x7E]/g, ""), {
        format: "CODE128B",
        displayValue: false,
        margin: 12,
        width: 1.5,
        height: 80,
        background: "#ffffff",
        lineColor: "#000000",
      });
    } catch {
      svgRef.current.replaceChildren();
    }
  }, [sku]);

  const style = {
    "--barcode-x": `${calibration.x}mm`,
    "--barcode-y": `${calibration.y}mm`,
    "--barcode-width": `${calibration.width}%`,
    "--barcode-height": `${calibration.height}mm`,
    "--barcode-align": calibration.align,
  } as CSSProperties;

  return (
    <div id={id} className={className} style={style}>
      <div className="barcode-inner">
        <div className="barcode-heading">Sku Code: {sku}</div>
        <div className="barcode-svg">
          <svg ref={svgRef} role="img" aria-label={`Code 128 B barcode for ${sku}`} />
        </div>
        <div className="barcode-human-readable">{sku}</div>
      </div>
    </div>
  );
}

function statusPill(product: Product) {
  if (product.dataStatus === "invalid") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#F6C8C8] bg-[#FDECEC] px-2 py-0.5 text-[11px] font-medium text-[#DC4545]">
        <AlertTriangle className="h-3 w-3" />
        Invalid
      </span>
    );
  }
  if (product.dataStatus === "needs_attention") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#F3DFAB] bg-[#FFF6DF] px-2 py-0.5 text-[11px] font-medium text-[#B67C0A]">
        <AlertTriangle className="h-3 w-3" />
        Needs attention
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-[#CBE7D5] bg-[#EAF5EE] px-2 py-0.5 text-[11px] font-medium text-[#16834A]">
      <CheckCircle2 className="h-3 w-3" />
      Complete
    </span>
  );
}

export function StickerBarcodeGenerator() {
  // Server-paginated catalog state
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [vendors, setVendors] = useState<string[]>([]);
  const [categoryCounts, setCategoryCounts] = useState<CategoryCounts>(DEFAULT_CATEGORY_COUNTS);
  const [statusCounts, setStatusCounts] = useState<StatusCounts>(DEFAULT_STATUS_COUNTS);
  const [catalogCategory, setCatalogCategory] = useState<CatalogCategoryFilter>("all");
  const [catalogStatus, setCatalogStatus] = useState<ProductStatusFilter>("all");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");
  const [catalogView, setCatalogView] = useState<"grid" | "list">("grid");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // Generator controls state (existing + batch run)
  const [searchProducts, setSearchProducts] = useState<Product[]>([]);
  const [query1, setQuery1] = useState("");
  const [query2, setQuery2] = useState("");
  const [product1, setProduct1] = useState<Product | null>(null);
  const [product2, setProduct2] = useState<Product | null>(null);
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
  const [manufacturingMonth, setManufacturingMonth] = useState(
    () => `${months[new Date().getMonth()]}-${String(new Date().getFullYear()).slice(-2)}`
  );
  const [batchOverride, setBatchOverride] = useState("");
  const [address, setAddress] = useState(DEFAULT_ADDRESS);
  const [customerCare, setCustomerCare] = useState(
    "In case of consumer complaints, please contact customer care manager"
  );
  const [helpline, setHelpline] = useState("1800 2030 777");
  const [email, setEmail] = useState("help@myfrido.com");
  const [calibration, setCalibration] = useState<Calibration>(DEFAULT_CALIBRATION);
  const [barcodeSku, setBarcodeSku] = useState("");
  const [stickerFit, setStickerFit] = useState({ scale: 1, marginBottom: 0 });
  const stickerInnerRef = useRef<HTMLDivElement | null>(null);
  const selectedSkusRef = useRef<{ p1: boolean; p2: boolean }>({ p1: false, p2: false });

  // Batch label run queue
  const [batchQueue, setBatchQueue] = useState<BatchLabelEntry[]>([]);
  const [batchPreviewOpen, setBatchPreviewOpen] = useState(false);
  const [batchPrintView, setBatchPrintView] = useState<"price" | "barcode">("price");

  const chooseProduct1 = useCallback((product: Product) => {
    selectedSkusRef.current.p1 = true;
    setProduct1(product);
    setQuery1(product.sku);
    setBarcodeSku(product.sku);
    const option = product.vendorOptions[0] ?? null;
    setVendor1(option);
    setManufacturer(option?.vendorName ?? "");
    setStandard(option ? (option.isStandard ?? "") : (product.isStandard ?? ""));
    setCml(
      option
        ? option.cmlNumber
          ? `C/ML-${option.cmlNumber}`
          : ""
        : (product.cmlNumber ?? "")
    );
    setCommonName(product.commonName);
    setSizeLine(product.sizeLine);
    setMrp(currency(product.mrp));
    setBatchOverride("");
  }, []);

  const chooseProduct2 = useCallback((product: Product) => {
    selectedSkusRef.current.p2 = true;
    setProduct2(product);
    setQuery2(product.sku);
  }, []);

  // Fetch paginated catalog from server
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoading(true);
        setLoadError("");
        try {
          const params = new URLSearchParams();
          if (catalogSearch.trim()) params.set("q", catalogSearch.trim());
          if (vendorFilter) params.set("vendor", vendorFilter);
          if (catalogCategory !== "all") params.set("category", catalogCategory);
          if (catalogStatus !== "all") params.set("status", catalogStatus);
          params.set("page", String(page));
          params.set("pageSize", String(pageSize));

          const response = await fetch(`/api/sticker-generator/products?${params.toString()}`, {
            cache: "no-store",
          });
          const data = (await response.json()) as {
            products?: Product[];
            vendors?: string[];
            page?: number;
            pageSize?: number;
            totalCount?: number;
            totalPages?: number;
            categoryCounts?: CategoryCounts;
            statusCounts?: StatusCounts;
            error?: string;
          };
          if (!response.ok) throw new Error(data.error ?? "Could not load products");
          if (cancelled) return;

          const nextProducts = data.products ?? [];
          setCatalogProducts(nextProducts);
          setVendors(data.vendors ?? []);
          setTotalCount(data.totalCount ?? nextProducts.length);
          setTotalPages(data.totalPages ?? 1);
          setCategoryCounts(data.categoryCounts ?? DEFAULT_CATEGORY_COUNTS);
          setStatusCounts(data.statusCounts ?? DEFAULT_STATUS_COUNTS);

          if (!selectedSkusRef.current.p1 && nextProducts.length > 0) {
            chooseProduct1(nextProducts[0]);
          }
          if (!selectedSkusRef.current.p2 && nextProducts.length > 1) {
            chooseProduct2(nextProducts[1]);
          }
        } catch (error) {
          if (!cancelled) {
            setLoadError(error instanceof Error ? error.message : "Could not load products");
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    catalogCategory,
    catalogSearch,
    catalogStatus,
    chooseProduct1,
    chooseProduct2,
    page,
    pageSize,
    vendorFilter,
  ]);

  // Keep SKU search dropdown responsive across the full catalog when typing into query1/query2
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const searches = [...new Set([query1.trim(), query2.trim()].filter(Boolean))];
          if (searches.length === 0) {
            setSearchProducts(catalogProducts);
            return;
          }
          const responses = await Promise.all(
            searches.map(async (search) => {
              const params = new URLSearchParams({ q: search, pageSize: "35" });
              if (vendorFilter) params.set("vendor", vendorFilter);
              const res = await fetch(`/api/sticker-generator/products?${params.toString()}`, {
                cache: "no-store",
              });
              if (!res.ok) return [] as Product[];
              const payload = (await res.json()) as { products?: Product[] };
              return payload.products ?? [];
            })
          );
          if (cancelled) return;
          const unique = new Map<string, Product>();
          for (const item of [...catalogProducts, ...responses.flat()]) {
            unique.set(item.sku, item);
          }
          setSearchProducts([...unique.values()]);
        } catch {
          // Keep current catalog list if background typeahead lookup fails
        }
      })();
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [catalogProducts, query1, query2, vendorFilter]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      try {
        const savedAddress = localStorage.getItem(ADDRESS_KEY);
        if (savedAddress) setAddress(savedAddress);
        const saved = JSON.parse(
          localStorage.getItem(CALIBRATION_KEY) ?? "null"
        ) as Partial<Calibration> | null;
        if (saved) {
          setCalibration({
            x: Number.isFinite(Number(saved.x)) ? Number(saved.x) : DEFAULT_CALIBRATION.x,
            y: Number.isFinite(Number(saved.y)) ? Number(saved.y) : DEFAULT_CALIBRATION.y,
            width: Number.isFinite(Number(saved.width))
              ? Number(saved.width)
              : DEFAULT_CALIBRATION.width,
            height: Number.isFinite(Number(saved.height))
              ? Number(saved.height)
              : DEFAULT_CALIBRATION.height,
            align: ["flex-start", "center", "flex-end"].includes(saved.align ?? "")
              ? (saved.align as Calibration["align"])
              : DEFAULT_CALIBRATION.align,
          });
        }
      } catch {
        /* Browser storage is optional. */
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const selectVendor = (option: VendorOption) => {
    setVendor1(option);
    setManufacturer(option.vendorName);
    setStandard(option.isStandard ?? "");
    setCml(option.cmlNumber ? `C/ML-${option.cmlNumber}` : "");
  };

  const updateCalibration = (key: keyof Omit<Calibration, "align">, value: number) => {
    const next = { ...calibration, [key]: value };
    setCalibration(next);
    try {
      localStorage.setItem(CALIBRATION_KEY, JSON.stringify(next));
    } catch {
      /* Browser storage is optional. */
    }
  };

  const configFor = useCallback(
    (
      product: Pick<
        Product,
        "sku" | "name" | "color" | "sizeLine" | "commonName" | "mrp" | "cmlNumber" | "isStandard" | "vendorOptions"
      >,
      alt = false
    ): StickerConfig => {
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
        batch: alt
          ? batchSuffix(product.sku, manufacturingMonth)
          : batchOverride || batchSuffix(product.sku, manufacturingMonth),
        address,
        customerCare,
        helpline,
        email,
      };
    },
    [
      address,
      batchOverride,
      cml,
      commonName,
      customerCare,
      email,
      helpline,
      manufacturer,
      manufacturingMonth,
      mrp,
      sizeLine,
      standard,
      vendor1,
    ]
  );

  const primaryConfig = product1 ? configFor(product1) : null;
  const secondaryProduct = mode === "same" ? product1 : product2;
  const secondaryConfig = secondaryProduct
    ? mode === "same"
      ? primaryConfig
      : configFor(secondaryProduct, true)
    : null;
  const activeBarcodeSku = (barcodeSku.trim() || product1?.sku || "").toUpperCase();

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const actualHeight = stickerInnerRef.current?.scrollHeight ?? 0;
      const scale = actualHeight > 542 ? Math.max(0.78, 542 / actualHeight) : 1;
      const marginBottom = actualHeight > 542 ? Math.round(actualHeight * (scale - 1)) : 0;
      setStickerFit((current) =>
        current.scale === scale && current.marginBottom === marginBottom
          ? current
          : { scale, marginBottom }
      );
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    product1,
    product2,
    mode,
    commonName,
    sizeLine,
    mrp,
    manufacturer,
    standard,
    cml,
    manufacturingMonth,
    batchOverride,
    address,
    customerCare,
    helpline,
    email,
    includeBis,
    activeView,
  ]);

  const exportSnapshot = () => {
    const stickerPage = document.getElementById("sticker-print-page");
    const stickerMarkup = stickerPage?.innerHTML ?? "";
    const complianceClass = stickerPage?.classList.contains("sheet-has-compliance")
      ? " sheet-has-compliance"
      : "";
    const barcodeMarkup = document.getElementById("barcode-print-page")?.outerHTML ?? "";
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Frido sticker and barcode labels</title><style>
      @page sticker{size:4in 6in;margin:0}@page barcode{size:75mm 26mm;margin:0}*{box-sizing:border-box}body{margin:0;color:#000;font-family:Arial,sans-serif}.sheet{page:sticker;width:4in;height:6in;padding:.06in .22in;display:flex;flex-direction:column;justify-content:center;overflow:hidden}.sticker-sheet-inner{width:100%;display:flex;flex-direction:column;gap:.34in;transform-origin:top center}.sheet-has-compliance .sticker-sheet-inner{gap:.14in}.sticker-generator-table{width:100%;border-collapse:collapse;table-layout:fixed;border:1px solid #000}.sticker-generator-table td{border:1px solid #000;padding:2px 4px;font:600 7.5pt/1.13 Arial,sans-serif;vertical-align:middle;overflow-wrap:anywhere}.sticker-generator-table td:first-child{width:34%}.sticker-generator-table td:nth-child(2){width:66%}.sticker-qty{text-align:center;padding:10px 4px!important;font-size:8.5pt!important}.has-compliance td{padding:1.5px 4px}.sticker-address{font-size:7.2pt!important}.sticker-care{font-size:6.4pt!important}.barcode-label-preview{page:barcode;width:75mm;height:26mm;padding:2mm 3.5mm;display:flex;flex-direction:column;justify-content:center;align-items:center;font-family:monospace;overflow:hidden}.barcode-inner{width:72%;display:flex;flex-direction:column;align-items:center;gap:.7mm}.barcode-heading{width:100%;font-size:7.2pt;font-weight:bold}.barcode-svg{width:100%;height:9.5mm}.barcode-svg svg{width:100%;height:100%}.barcode-human-readable{font-size:11.5pt;font-weight:bold;letter-spacing:.8px}.page-break{page:barcode;width:75mm;height:26mm;break-before:page}</style></head><body><main class="sheet${complianceClass}">${stickerMarkup}</main><div class="page-break">${barcodeMarkup}</div></body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "Frido_Label_Snapshot.html";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const print = (view: "price" | "barcode") => {
    setActiveView(view);
    document.body.classList.remove("print-sticker-generator", "print-barcode-generator");
    document.body.classList.add(
      view === "price" ? "print-sticker-generator" : "print-barcode-generator"
    );
    let style = document.getElementById("sticker-generator-page-size") as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement("style");
      style.id = "sticker-generator-page-size";
      document.head.appendChild(style);
    }
    style.textContent = `@page { size: ${view === "price" ? "4in 6in" : "75mm 26mm"}; margin: 0; }`;
    window.setTimeout(() => window.print(), 80);
  };

  const printBatch = () => {
    let style = document.getElementById("sticker-generator-page-size") as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement("style");
      style.id = "sticker-generator-page-size";
      document.head.appendChild(style);
    }
    style.textContent = `@page { size: ${batchPrintView === "price" ? "4in 6in" : "75mm 26mm"}; margin: 0; }`;
    window.setTimeout(() => window.print(), 100);
  };

  useEffect(() => {
    const done = () =>
      document.body.classList.remove("print-sticker-generator", "print-barcode-generator");
    window.addEventListener("afterprint", done);
    return () => window.removeEventListener("afterprint", done);
  }, []);

  const categoryChips = useMemo(() => buildCategoryChips(categoryCounts), [categoryCounts]);

  const batchTotalLabels = useMemo(
    () => batchQueue.reduce((sum, item) => sum + clampBatchQuantity(item.quantity), 0),
    [batchQueue]
  );

  const batchSheetPages = useMemo(() => paginateBatchPriceSheets(batchQueue), [batchQueue]);
  const batchExpandedCopies = useMemo(() => expandBatchLabelCopies(batchQueue), [batchQueue]);

  const dropdownProducts = useMemo(() => {
    const map = new Map<string, Product>();
    for (const item of [...catalogProducts, ...searchProducts]) {
      map.set(item.sku, item);
    }
    return [...map.values()];
  }, [catalogProducts, searchProducts]);

  return (
    <section className="sticker-gen-root space-y-5">
      <div className="sticker-gen-topbar flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold tracking-wide text-[#929292] uppercase">
            Printing tools
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            Sticker &amp; Barcode Generator
          </h1>
          <p className="mt-1 text-sm text-[#666666]">
            4 × 6 inch price stickers and 75 × 26 mm Code 128 B labels.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {batchQueue.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setBatchPrintView(activeView);
                setBatchPreviewOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg border border-[#F3DFAB] bg-[#FFF6DF] px-3 py-2 text-sm font-semibold text-[#171717]"
            >
              <Layers className="h-4 w-4 text-[#B67C0A]" />
              Batch preview ({batchTotalLabels} labels)
            </button>
          )}
          <button
            onClick={exportSnapshot}
            type="button"
            disabled={!product1 || (mode === "different" && (!product2 || product1.sku === product2.sku))}
            className="inline-flex items-center gap-2 rounded-lg border border-[#DCDCD7] bg-white px-3 py-2 text-sm font-medium disabled:opacity-50"
          >
            <Download className="h-4 w-4" /> Export offline snapshot
          </button>
          <button
            onClick={() => print(activeView)}
            type="button"
            disabled={
              !product1 ||
              (activeView === "price" && mode === "different" && (!product2 || product1.sku === product2.sku))
            }
            className="inline-flex items-center gap-2 rounded-lg bg-[#171717] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            <Printer className="h-4 w-4" /> Print {activeView === "price" ? "4 × 6" : "75 × 26"}
          </button>
        </div>
      </div>

      {loadError && (
        <p className="rounded-lg bg-[#FDECEC] p-3 text-sm text-[#9B2C2C]">{loadError}</p>
      )}

      {/* Browsable Product Catalog directly below page title */}
      <div className="sticker-gen-controls rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#171717]">Product Catalog</h2>
            <p className="text-xs text-[#666666]">
              Browse verified catalog SKUs by category, select a product to populate sticker
              inputs, or queue SKUs for a batch label run.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-[#666666] tabular-nums">
              {loading ? "Loading catalog…" : `${totalCount} matching · Page ${page} of ${totalPages}`}
            </span>
            <div className="flex rounded-lg border border-[#EAEAE7] bg-[#FAFAF8] p-0.5">
              <button
                type="button"
                aria-label="Grid view"
                onClick={() => setCatalogView("grid")}
                className={`rounded-md p-1.5 ${
                  catalogView === "grid" ? "bg-white text-[#171717] shadow-xs" : "text-[#666666]"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="List view"
                onClick={() => setCatalogView("list")}
                className={`rounded-md p-1.5 ${
                  catalogView === "list" ? "bg-white text-[#171717] shadow-xs" : "text-[#666666]"
                }`}
              >
                <ListIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Category Chips (server-computed full-catalog counts) */}
        <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Product categories">
          {categoryChips.map((chip) => {
            const active = catalogCategory === chip.key;
            const isUncat = chip.key === "uncategorized";
            return (
              <button
                key={chip.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setCatalogCategory(chip.key);
                  setPage(1);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? "border-[#171717] bg-[#171717] text-white"
                    : isUncat
                      ? "border-[#F3DFAB] bg-[#FFF6DF] text-[#9C6908] hover:border-[#D99A16]"
                      : "border-[#DCDCD7] bg-[#FAFAF8] text-[#171717] hover:bg-white"
                }`}
              >
                <span>{chip.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none tabular-nums ${
                    active
                      ? "bg-[#FCD10C] text-[#080808]"
                      : "bg-white text-[#666666] border border-[#EAEAE7]"
                  }`}
                >
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Catalog Search & Filters */}
        <div className="mt-3 grid gap-2.5 md:grid-cols-[1fr_200px_220px]">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#929292]" />
            <input
              type="search"
              value={catalogSearch}
              onChange={(event) => {
                setCatalogSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Search SKU, product name, colour, or barcode…"
              className="w-full rounded-lg border border-[#DCDCD7] bg-white py-2 pr-3 pl-9 text-sm text-[#171717] outline-none focus:border-[#171717]"
            />
          </div>

          <select
            aria-label="Filter catalog by vendor"
            className={inputClass}
            value={vendorFilter}
            onChange={(event) => {
              selectedSkusRef.current = { p1: false, p2: false };
              setVendorFilter(event.target.value);
              setPage(1);
            }}
          >
            <option value="">All vendors ({vendors.length})</option>
            {vendors.map((vendor) => (
              <option key={vendor} value={vendor}>
                {vendor}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter catalog by data status"
            className={inputClass}
            value={catalogStatus}
            onChange={(event) => {
              setCatalogStatus(event.target.value as ProductStatusFilter);
              setPage(1);
            }}
          >
            <option value="all">All data statuses ({statusCounts.all})</option>
            <option value="complete">Complete ({statusCounts.complete})</option>
            <option value="needs_attention">Needs attention ({statusCounts.needs_attention})</option>
            <option value="uncategorized">Uncategorized ({statusCounts.uncategorized})</option>
            <option value="missing_compliance">
              Missing compliance ({statusCounts.missing_compliance})
            </option>
            <option value="missing_mrp">Missing MRP ({statusCounts.missing_mrp})</option>
            <option value="invalid">Invalid ({statusCounts.invalid})</option>
          </select>
        </div>

        {/* Product Catalog Cards / Rows */}
        {catalogProducts.length === 0 && !loading ? (
          <div className="mt-4 rounded-xl border border-dashed border-[#DCDCD7] bg-[#FAFAF8] px-4 py-8 text-center text-xs text-[#666666]">
            No products matched the current category, vendor, search, or data status filters.
          </div>
        ) : catalogView === "grid" ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {catalogProducts.map((product) => {
              const selectedPrimary = product1?.sku === product.sku;
              const inBatch = batchQueue.find((item) => item.product.sku === product.sku);
              const primaryVendor = product.vendorOptions[0];
              return (
                <div
                  key={product.sku}
                  className={`flex flex-col justify-between rounded-xl border p-3 transition-colors ${
                    selectedPrimary
                      ? "border-[#171717] bg-[#FAFAF8] ring-1 ring-[#171717]"
                      : "border-[#EAEAE7] bg-white hover:border-[#DCDCD7]"
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => chooseProduct1(product)}
                        className="text-left font-mono text-xs font-semibold text-[#171717] hover:underline"
                      >
                        {product.sku}
                      </button>
                      {statusPill(product)}
                    </div>
                    <p
                      className="mt-1 line-clamp-2 text-xs font-medium text-[#171717]"
                      title={product.name}
                    >
                      {product.name}
                    </p>
                    <p className="mt-1 text-[11px] text-[#666666]">
                      {product.color || "No colour"} · {product.size || "No size"}
                    </p>
                    {product.scanIdentifier && (
                      <p className="mt-0.5 font-mono text-[10px] text-[#929292]">
                        Barcode: {product.scanIdentifier}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1">
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                          product.isUncategorized
                            ? "border-[#F3DFAB] bg-[#FFF6DF] text-[#9C6908]"
                            : "border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]"
                        }`}
                      >
                        {product.canonicalCategory ?? "Uncategorized"}
                      </span>
                      <span className="rounded-md border border-[#EAEAE7] bg-[#FAFAF8] px-1.5 py-0.5 text-[10px] text-[#666666]">
                        {primaryVendor
                          ? `${primaryVendor.vendorName}${primaryVendor.cmlNumber ? ` · ${primaryVendor.cmlNumber}` : ""}`
                          : product.cmlNumber
                            ? `CM/L ${product.cmlNumber}`
                            : "No vendor"}
                      </span>
                      {product.stickerCount > 0 && (
                        <span className="rounded-md border border-[#CFE0FB] bg-[#EDF4FE] px-1.5 py-0.5 text-[10px] text-[#2B5FA8]">
                          {product.stickerCount} sticker{product.stickerCount > 1 ? "s" : ""}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-[#F0F0ED] pt-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => chooseProduct1(product)}
                        className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                          selectedPrimary
                            ? "bg-[#171717] text-white"
                            : "border border-[#DCDCD7] bg-white text-[#171717] hover:bg-[#FAFAF8]"
                        }`}
                      >
                        {selectedPrimary ? "Selected" : "Use SKU"}
                      </button>
                      {mode === "different" && product1?.sku !== product.sku && (
                        <button
                          type="button"
                          onClick={() => chooseProduct2(product)}
                          className="rounded-md border border-[#DCDCD7] bg-white px-2 py-1 text-[11px] font-medium text-[#666666] hover:text-[#171717]"
                        >
                          Slot 2
                        </button>
                      )}
                      <Link
                        href={`/products/${encodeURIComponent(product.sku)}`}
                        aria-label={`View product details for ${product.sku}`}
                        className="inline-flex items-center gap-0.5 rounded-md border border-[#EAEAE7] bg-[#FAFAF8] px-1.5 py-1 text-[11px] text-[#666666] hover:text-[#171717]"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </Link>
                    </div>

                    {inBatch ? (
                      <div className="flex items-center gap-1 rounded-md border border-[#171717] bg-[#FAFAF8] px-1 py-0.5">
                        <button
                          type="button"
                          aria-label={`Decrease batch quantity for ${product.sku}`}
                          onClick={() => {
                            if (inBatch.quantity <= 1) {
                              setBatchQueue((q) => removeBatchQueueItem(q, product.sku));
                            } else {
                              setBatchQueue((q) =>
                                setBatchQueueQuantity(q, product.sku, inBatch.quantity - 1)
                              );
                            }
                          }}
                          className="p-0.5 text-[#171717]"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="min-w-[18px] text-center text-[11px] font-semibold tabular-nums">
                          {inBatch.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase batch quantity for ${product.sku}`}
                          onClick={() =>
                            setBatchQueue((q) => upsertBatchQueueItem(q, product, 1))
                          }
                          className="p-0.5 text-[#171717]"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setBatchQueue((q) => upsertBatchQueueItem(q, product, 1))}
                        className="inline-flex items-center gap-1 rounded-md border border-[#DCDCD7] bg-white px-2 py-1 text-[11px] font-medium text-[#171717] hover:bg-[#FFF6DF]"
                      >
                        <Plus className="h-3 w-3" /> Batch
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-[#EAEAE7]">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[#EAEAE7] bg-[#FAFAF8] text-[#666666]">
                <tr>
                  <th className="px-3 py-2 font-semibold">SKU / Barcode</th>
                  <th className="px-3 py-2 font-semibold">Product Name</th>
                  <th className="px-3 py-2 font-semibold">Category</th>
                  <th className="px-3 py-2 font-semibold">Color / Size</th>
                  <th className="px-3 py-2 font-semibold">Vendor / CM-L</th>
                  <th className="px-3 py-2 font-semibold">Status</th>
                  <th className="px-3 py-2 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEAE7]">
                {catalogProducts.map((product) => {
                  const selectedPrimary = product1?.sku === product.sku;
                  const primaryVendor = product.vendorOptions[0];
                  const inBatch = batchQueue.find((item) => item.product.sku === product.sku);
                  return (
                    <tr
                      key={product.sku}
                      className={selectedPrimary ? "bg-[#FAFAF8]" : "hover:bg-[#FAFAF8]"}
                    >
                      <td className="px-3 py-2">
                        <div className="font-mono font-semibold text-[#171717]">{product.sku}</div>
                        {product.scanIdentifier && (
                          <div className="font-mono text-[10px] text-[#929292]">
                            {product.scanIdentifier}
                          </div>
                        )}
                      </td>
                      <td className="max-w-[220px] truncate px-3 py-2 font-medium text-[#171717]">
                        {product.name}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                            product.isUncategorized
                              ? "border-[#F3DFAB] bg-[#FFF6DF] text-[#9C6908]"
                              : "border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]"
                          }`}
                        >
                          {product.canonicalCategory ?? "Uncategorized"}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-[#666666]">
                        {product.color || "—"} · {product.size || "—"}
                      </td>
                      <td className="px-3 py-2 text-[#666666]">
                        {primaryVendor
                          ? `${primaryVendor.vendorName}${primaryVendor.cmlNumber ? ` (${primaryVendor.cmlNumber})` : ""}`
                          : product.cmlNumber ?? "No vendor"}
                      </td>
                      <td className="px-3 py-2">{statusPill(product)}</td>
                      <td className="px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => chooseProduct1(product)}
                            className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                              selectedPrimary
                                ? "bg-[#171717] text-white"
                                : "border border-[#DCDCD7] bg-white text-[#171717]"
                            }`}
                          >
                            {selectedPrimary ? "Selected" : "Select"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setBatchQueue((q) => upsertBatchQueueItem(q, product, 1))}
                            className="rounded-md border border-[#DCDCD7] bg-white px-2 py-1 text-[11px] font-medium text-[#171717]"
                          >
                            {inBatch ? `+ Batch (${inBatch.quantity})` : "+ Batch"}
                          </button>
                          <Link
                            href={`/products/${encodeURIComponent(product.sku)}`}
                            className="rounded-md border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-1 text-[11px] text-[#666666] hover:text-[#171717]"
                          >
                            Details
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Catalog Pagination Footer */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#EAEAE7] pt-3 text-xs text-[#666666]">
          <div className="flex items-center gap-2">
            <span>Rows per page:</span>
            <select
              aria-label="Catalog page size"
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.target.value));
                setPage(1);
              }}
              className="rounded-md border border-[#DCDCD7] bg-white px-2 py-1 text-xs text-[#171717]"
            >
              <option value={12}>12</option>
              <option value={24}>24</option>
              <option value={48}>48</option>
            </select>
            <span className="tabular-nums">Total: {totalCount}</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-md border border-[#DCDCD7] bg-white px-2.5 py-1 font-medium text-[#171717] disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <span className="px-2 font-medium text-[#171717] tabular-nums">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-md border border-[#DCDCD7] bg-white px-2.5 py-1 font-medium text-[#171717] disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Batch Label Run Selection Bar */}
        {batchQueue.length > 0 && (
          <div className="mt-4 rounded-xl border border-[#F3DFAB] bg-[#FFFDF5] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-[#B67C0A]" />
                <span className="text-xs font-semibold text-[#171717]">
                  Batch label run ({batchQueue.length} SKU{batchQueue.length > 1 ? "s" : ""} ·{" "}
                  {batchTotalLabels} label{batchTotalLabels > 1 ? "s" : ""})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Batch print format"
                  value={batchPrintView}
                  onChange={(event) =>
                    setBatchPrintView(event.target.value as "price" | "barcode")
                  }
                  className="rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#171717]"
                >
                  <option value="price">
                    4 × 6 in Price Stickers ({batchSheetPages.length} sheet
                    {batchSheetPages.length > 1 ? "s" : ""})
                  </option>
                  <option value="barcode">
                    75 × 26 mm Barcodes ({batchExpandedCopies.length} labels)
                  </option>
                </select>
                <button
                  type="button"
                  onClick={() => setBatchQueue([])}
                  className="rounded-lg border border-[#DCDCD7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#DC4545] hover:bg-[#FDECEC]"
                >
                  Clear batch
                </button>
                <button
                  type="button"
                  onClick={() => setBatchPreviewOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#171717] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Printer className="h-3.5 w-3.5 text-[#FCD10C]" />
                  Review &amp; Print Batch
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap gap-2">
              {batchQueue.map((entry) => (
                <div
                  key={entry.product.sku}
                  className="flex items-center gap-2 rounded-lg border border-[#EAEAE7] bg-white px-2.5 py-1.5 text-xs"
                >
                  <span className="font-mono font-semibold text-[#171717]">
                    {entry.product.sku}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    aria-label={`Quantity for ${entry.product.sku}`}
                    value={entry.quantity}
                    onChange={(event) =>
                      setBatchQueue((q) =>
                        setBatchQueueQuantity(q, entry.product.sku, Number(event.target.value))
                      )
                    }
                    className="w-14 rounded border border-[#DCDCD7] px-1.5 py-0.5 text-center font-semibold tabular-nums"
                  />
                  <button
                    type="button"
                    aria-label={`Remove ${entry.product.sku} from batch`}
                    onClick={() =>
                      setBatchQueue((q) => removeBatchQueueItem(q, entry.product.sku))
                    }
                    className="text-[#929292] hover:text-[#DC4545]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <p className="sticker-gen-topbar rounded-lg border border-[#EAEAE7] bg-white px-3 py-2 text-xs text-[#666666]">
        <strong className="text-[#171717]">TSC TH340:</strong> price stickers — 4 × 6 in, portrait,
        margins none, one page; barcode labels — 75 × 26 mm, portrait, margins none, 100% scale.
      </p>

      <div className="grid gap-5 xl:grid-cols-[minmax(340px,460px)_1fr]">
        <div className="sticker-gen-controls min-w-0 space-y-4">
          <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-semibold">Product selection</h2>
              <span className="text-xs text-[#929292]">
                {loading ? "Loading…" : `${totalCount} results`}
              </span>
            </div>
            <ProductSearch
              label="Sticker 1 SKU"
              value={query1}
              onChange={setQuery1}
              onSelect={chooseProduct1}
              vendor={vendorFilter}
              products={dropdownProducts}
            />
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setMode("same")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold ${
                  mode === "same" ? "bg-[#171717] text-white" : "border border-[#DCDCD7] bg-white"
                }`}
              >
                Same SKU × 2
              </button>
              <button
                type="button"
                onClick={() => setMode("different")}
                className={`rounded-lg px-3 py-2 text-xs font-semibold ${
                  mode === "different"
                    ? "bg-[#171717] text-white"
                    : "border border-[#DCDCD7] bg-white"
                }`}
              >
                Two different SKUs
              </button>
            </div>
            {mode === "different" && (
              <div className="mt-4">
                <ProductSearch
                  label="Sticker 2 SKU"
                  value={query2}
                  onChange={setQuery2}
                  onSelect={chooseProduct2}
                  vendor={vendorFilter}
                  products={dropdownProducts}
                  excludeSku={product1?.sku}
                />
              </div>
            )}
            {vendor1 && product1 && product1.vendorOptions.length > 1 && (
              <div className="mt-4">
                <p className={labelClass}>Available vendors / CM-L for {product1.sku}</p>
                <div className="flex flex-wrap gap-2">
                  {product1.vendorOptions.map((option) => (
                    <button
                      key={`${option.vendorName}-${option.cmlNumber}`}
                      type="button"
                      onClick={() => selectVendor(option)}
                      className={`rounded-full border px-3 py-1.5 text-xs ${
                        vendor1 === option
                          ? "border-[#171717] bg-[#171717] text-white"
                          : "border-[#DCDCD7] bg-white"
                      }`}
                    >
                      {option.vendorName} ({option.cmlNumber ?? "No CM/L"})
                      {option.verificationStatus !== "verified" ? " · Verify" : ""}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {product1 && (
              <div className="mt-4 flex items-center justify-between gap-2 rounded-lg bg-[#FAFAF8] p-3 text-xs text-[#666666]">
                <div>
                  <strong className="text-[#171717]">{product1.sku}</strong>
                  <br />
                  {product1.name} · {product1.color || "Colour not in item master"}
                </div>
                <Link
                  href={`/products/${encodeURIComponent(product1.sku)}`}
                  className="shrink-0 rounded-md border border-[#DCDCD7] bg-white px-2.5 py-1 text-[11px] font-medium text-[#171717] hover:bg-[#F5F5F2]"
                >
                  Product details
                </Link>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-semibold">Sticker details</h2>
              <div className="flex gap-1 rounded-lg bg-[#F5F5F2] p-1">
                <button
                  type="button"
                  onClick={() => setIncludeBis(true)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                    includeBis ? "bg-white shadow-sm" : "text-[#666666]"
                  }`}
                >
                  With BIS / CM-L
                </button>
                <button
                  type="button"
                  onClick={() => setIncludeBis(false)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                    !includeBis ? "bg-white shadow-sm" : "text-[#666666]"
                  }`}
                >
                  Without
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label>
                <span className={labelClass}>Common name</span>
                <input
                  className={inputClass}
                  value={commonName}
                  onChange={(event) => setCommonName(event.target.value)}
                />
              </label>
              <label>
                <span className={labelClass}>Size / dimensions</span>
                <input
                  className={inputClass}
                  value={sizeLine}
                  onChange={(event) => setSizeLine(event.target.value)}
                />
              </label>
              <label>
                <span className={labelClass}>MRP (₹)</span>
                <input
                  className={inputClass}
                  value={mrp}
                  onChange={(event) => setMrp(event.target.value)}
                  inputMode="decimal"
                />
              </label>
              <label>
                <span className={labelClass}>Manufacturing month / year</span>
                <input
                  className={inputClass}
                  value={manufacturingMonth}
                  onChange={(event) => setManufacturingMonth(event.target.value)}
                  placeholder="Dec-26"
                />
              </label>
              <label>
                <span className={labelClass}>Manufacturer</span>
                <input
                  className={inputClass}
                  value={manufacturer}
                  onChange={(event) => setManufacturer(event.target.value)}
                />
              </label>
              <label>
                <span className={labelClass}>Batch suffix</span>
                <input
                  className={inputClass}
                  value={batchOverride || (product1 ? batchSuffix(product1.sku, manufacturingMonth) : "")}
                  onChange={(event) => setBatchOverride(event.target.value)}
                />
              </label>
              <label>
                <span className={labelClass}>BIS standard</span>
                <input
                  className={inputClass}
                  value={standard}
                  onChange={(event) => setStandard(event.target.value)}
                />
              </label>
              <label>
                <span className={labelClass}>CM/L number</span>
                <input
                  className={inputClass}
                  value={cml}
                  onChange={(event) => setCml(event.target.value)}
                />
              </label>
              <label className="sm:col-span-2">
                <span className={labelClass}>Manufacturer / marketer address</span>
                <input
                  className={inputClass}
                  value={address}
                  onChange={(event) => {
                    setAddress(event.target.value);
                    try {
                      localStorage.setItem(ADDRESS_KEY, event.target.value);
                    } catch {
                      /* Browser storage is optional. */
                    }
                  }}
                />
              </label>
              <label className="sm:col-span-2">
                <span className={labelClass}>Customer care text</span>
                <input
                  className={inputClass}
                  value={customerCare}
                  onChange={(event) => setCustomerCare(event.target.value)}
                />
              </label>
              <label>
                <span className={labelClass}>Helpline</span>
                <input
                  className={inputClass}
                  value={helpline}
                  onChange={(event) => setHelpline(event.target.value)}
                />
              </label>
              <label>
                <span className={labelClass}>Email</span>
                <input
                  className={inputClass}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
            </div>
          </div>

          <div className="rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center gap-2">
              <Barcode className="h-4 w-4" />
              <h2 className="font-semibold">75 × 26 mm barcode</h2>
            </div>
            <label>
              <span className={labelClass}>SKU encoded as Code 128 B</span>
              <input
                className={inputClass}
                value={barcodeSku}
                onChange={(event) => setBarcodeSku(event.target.value)}
                placeholder={product1?.sku ?? "Select a product"}
              />
            </label>
            <div className="mt-4 grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              {(
                [
                  ["x", "X offset", -15, 15, 0.5, "mm"],
                  ["y", "Y offset", -8, 8, 0.5, "mm"],
                  ["width", "Barcode width", 45, 100, 1, "%"],
                  ["height", "Barcode height", 6, 14, 0.5, "mm"],
                ] as const
              ).map(([key, label, min, max, step, unit]) => (
                <label key={key} className="text-xs text-[#666666]">
                  {label}{" "}
                  <strong className="float-right text-[#171717]">
                    {calibration[key]}
                    {unit}
                  </strong>
                  <input
                    aria-label={label}
                    type="range"
                    className="mt-1 w-full accent-[#171717]"
                    min={min}
                    max={max}
                    step={step}
                    value={calibration[key]}
                    onChange={(event) => updateCalibration(key, Number(event.target.value))}
                  />
                </label>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {(
                [
                  ["flex-start", "Left"],
                  ["center", "Center"],
                  ["flex-end", "Right"],
                ] as const
              ).map(([align, label]) => (
                <button
                  key={align}
                  type="button"
                  onClick={() => {
                    const next = { ...calibration, align };
                    setCalibration(next);
                    try {
                      localStorage.setItem(CALIBRATION_KEY, JSON.stringify(next));
                    } catch {
                      /* Browser storage is optional. */
                    }
                  }}
                  className={`rounded-md border px-2 py-1.5 text-xs font-semibold ${
                    calibration.align === align
                      ? "border-[#171717] bg-[#171717] text-white"
                      : "border-[#DCDCD7]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setCalibration(DEFAULT_CALIBRATION);
                try {
                  localStorage.setItem(CALIBRATION_KEY, JSON.stringify(DEFAULT_CALIBRATION));
                } catch {
                  /* Browser storage is optional. */
                }
              }}
              className="mt-3 inline-flex items-center gap-1 text-xs text-[#666666]"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset calibration
            </button>
          </div>
        </div>

        <div className="sticker-preview-card min-w-0 rounded-2xl border border-[#EAEAE7] bg-white p-4 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-semibold">Live preview</h2>
              <p className="mt-1 text-xs text-[#666666]">
                {activeView === "price"
                  ? "4 × 6 inch sheet · two stickers"
                  : "75 × 26 mm barcode label"}
              </p>
            </div>
            <div className="flex rounded-lg bg-[#F5F5F2] p-1">
              <button
                type="button"
                onClick={() => setActiveView("price")}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  activeView === "price" ? "bg-white shadow-sm" : "text-[#666666]"
                }`}
              >
                Price stickers
              </button>
              <button
                type="button"
                onClick={() => setActiveView("barcode")}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                  activeView === "barcode" ? "bg-white shadow-sm" : "text-[#666666]"
                }`}
              >
                Barcode
              </button>
            </div>
          </div>
          <div className="sticker-preview-canvas flex min-h-[480px] items-center justify-start overflow-auto rounded-xl bg-[#F5F5F2] p-3 sm:min-h-[650px] sm:justify-center sm:p-4">
            <div className={activeView === "price" ? "contents" : "preview-hidden"}>
              <div
                id="sticker-print-page"
                className={`sticker-generator-sheet${
                  primaryConfig &&
                  secondaryConfig &&
                  [primaryConfig, secondaryConfig].some(hasCompliance) &&
                  includeBis
                    ? " sheet-has-compliance"
                    : ""
                }`}
              >
                <div
                  ref={stickerInnerRef}
                  className="sticker-sheet-inner"
                  style={{
                    transform: `scaleY(${stickerFit.scale.toFixed(4)})`,
                    marginBottom: `${stickerFit.marginBottom}px`,
                  }}
                >
                  {primaryConfig && <StickerTable config={primaryConfig} showBis={includeBis} />}
                  {secondaryConfig && (
                    <StickerTable config={secondaryConfig} showBis={includeBis} />
                  )}
                </div>
              </div>
            </div>
            <div className={activeView === "barcode" ? "contents" : "preview-hidden"}>
              <BarcodePreview sku={activeBarcodeSku} calibration={calibration} />
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-[#929292]">
            <span>
              {mode === "same"
                ? `${product1?.sku ?? "Select product"} × 2`
                : `${product1?.sku ?? "Select product"} + ${product2?.sku ?? "Select product"}`}
            </span>
            <span>
              {includeBis ? "BIS row shown when source values exist" : "BIS / CM-L hidden"}
            </span>
          </div>
        </div>
      </div>

      {/* Batch Label Run Complete Print Preview Modal */}
      {batchPreviewOpen && batchQueue.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#080808]/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Batch label run print preview"
        >
          <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAEAE7] px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-[#171717]">
                  Batch Label Run Print Preview
                </h2>
                <p className="text-xs text-[#666666]">
                  {batchPrintView === "price"
                    ? `${batchSheetPages.length} sheet(s) · ${batchExpandedCopies.length} total price stickers (4 × 6 in)`
                    : `${batchExpandedCopies.length} Code 128 B barcode labels (75 × 26 mm)`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex rounded-lg bg-[#F5F5F2] p-1">
                  <button
                    type="button"
                    onClick={() => setBatchPrintView("price")}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                      batchPrintView === "price" ? "bg-white shadow-xs" : "text-[#666666]"
                    }`}
                  >
                    Price sheets ({batchSheetPages.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBatchPrintView("barcode")}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                      batchPrintView === "barcode" ? "bg-white shadow-xs" : "text-[#666666]"
                    }`}
                  >
                    Barcodes ({batchExpandedCopies.length})
                  </button>
                </div>
                <button
                  type="button"
                  onClick={printBatch}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#171717] px-3.5 py-2 text-xs font-semibold text-white"
                >
                  <Printer className="h-3.5 w-3.5 text-[#FCD10C]" />
                  Print batch
                </button>
                <button
                  type="button"
                  aria-label="Close batch print preview"
                  onClick={() => setBatchPreviewOpen(false)}
                  className="rounded-lg border border-[#DCDCD7] p-2 text-[#666666] hover:bg-[#F5F5F2]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid min-h-0 flex-1 overflow-auto bg-[#F5F5F2] p-5 lg:grid-cols-[280px_1fr] lg:gap-5">
              {/* Quantity summary sidebar */}
              <div className="mb-4 space-y-2 rounded-xl border border-[#EAEAE7] bg-white p-3.5 lg:mb-0 lg:self-start">
                <p className="text-xs font-semibold text-[#171717]">Batch quantities</p>
                {batchQueue.map((entry) => (
                  <div
                    key={entry.product.sku}
                    className="flex items-center justify-between gap-2 border-b border-[#F0F0ED] py-2 text-xs last:border-b-0"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono font-semibold text-[#171717]">
                        {entry.product.sku}
                      </p>
                      <p className="truncate text-[11px] text-[#666666]">{entry.product.name}</p>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={entry.quantity}
                      onChange={(event) =>
                        setBatchQueue((q) =>
                          setBatchQueueQuantity(q, entry.product.sku, Number(event.target.value))
                        )
                      }
                      className="w-14 rounded border border-[#DCDCD7] px-1.5 py-1 text-center font-semibold tabular-nums"
                    />
                  </div>
                ))}
              </div>

              {/* Screen preview of all pages */}
              <div className="min-w-0 space-y-4 overflow-x-auto">
                {batchPrintView === "price"
                  ? batchSheetPages.map((sheetPage) => {
                      const configs = sheetPage.stickers.map((item) =>
                        configFor(item.product, item.product.sku !== product1?.sku)
                      );
                      const sheetHasBis = includeBis && configs.some(hasCompliance);
                      return (
                        <div key={sheetPage.pageNumber} className="space-y-1.5">
                          <p className="text-xs font-medium text-[#666666]">
                            Sheet {sheetPage.pageNumber} ({sheetPage.stickers.map((s) => s.sku).join(" + ")})
                          </p>
                          <div
                            className={`sticker-generator-sheet mx-auto${
                              sheetHasBis ? " sheet-has-compliance" : ""
                            }`}
                          >
                            <div className="sticker-sheet-inner">
                              {configs.map((cfg, idx) => (
                                <StickerTable
                                  key={sheetPage.stickers[idx].key}
                                  config={cfg}
                                  showBis={includeBis}
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  : batchExpandedCopies.map((copy) => (
                      <div key={copy.key} className="flex flex-col items-center gap-1">
                        <p className="text-[11px] text-[#666666]">
                          {copy.sku} · Label {copy.copyNumber} of {copy.totalForSku}
                        </p>
                        <BarcodePreview
                          id={`batch-barcode-${copy.key}`}
                          sku={copy.sku}
                          calibration={calibration}
                        />
                      </div>
                    ))}
              </div>
            </div>
          </div>

          <PrintPortal>
            {batchPrintView === "price"
              ? batchSheetPages.map((sheetPage) => {
                  const configs = sheetPage.stickers.map((item) =>
                    configFor(item.product, item.product.sku !== product1?.sku)
                  );
                  const sheetHasBis = includeBis && configs.some(hasCompliance);
                  return (
                    <div
                      key={`print-${sheetPage.pageNumber}`}
                      className={`sticker-generator-sheet batch-generator-sheet-page${
                        sheetHasBis ? " sheet-has-compliance" : ""
                      }`}
                    >
                      <div className="sticker-sheet-inner">
                        {configs.map((cfg, idx) => (
                          <StickerTable
                            key={`print-${sheetPage.stickers[idx].key}`}
                            config={cfg}
                            showBis={includeBis}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })
              : batchExpandedCopies.map((copy) => (
                  <BarcodePreview
                    key={`print-${copy.key}`}
                    id={`print-barcode-${copy.key}`}
                    className="barcode-label-preview batch-barcode-label-page"
                    sku={copy.sku}
                    calibration={calibration}
                  />
                ))}
          </PrintPortal>
        </div>
      )}
    </section>
  );
}
