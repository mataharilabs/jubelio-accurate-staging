import { PriceListForm } from "@/components/price-list/form";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PriceListForm type="price_list" id={id} view />;
}
