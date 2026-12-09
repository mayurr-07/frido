import { ProductDetailClient } from "@/components/products/ProductDetailClient";

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ sku: string }>;
}) {
  const { sku } = await params;
  return <ProductDetailClient sku={decodeURIComponent(sku)} />;
}
