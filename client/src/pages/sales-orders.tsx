import { useState, Fragment } from "react";
import { formatDateMMDDYYYY } from "@/lib/dateUtils";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import {
  Plus,
  Search,
  FileText,
  ArrowRight,
  Trash2,
  Eye,
  Edit,
  RefreshCw,
  ShoppingCart,
  Globe,
  CheckCircle,
  Check,
  ChevronsUpDown,
  Gift,
} from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useLocation } from "wouter";
import type { Customer, Product } from "@shared/schema";

type SOStatus = "pending" | "confirmed" | "converted" | "cancelled";

const OVERDUE_CREDIT_HOLD_MESSAGE =
  "This customer has outstanding payments overdue by 90+ days. You cannot create new Invoice or Sales Order.";

function requestErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return "Please try again.";
  try {
    return JSON.parse(error.message.replace(/^\d+:\s*/, "")).message || error.message;
  } catch {
    return error.message;
  }
}

interface LineItem {
  id?: string;
  productId?: string | null;
  description: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  productCode?: string | null;
  cartoonBarcode?: string | null;
  packingSize?: string | null;
  category?: string | null;
  netWeightKgs?: string | null;
  grossWeightKgs?: string | null;
  isFreeFromScheme?: boolean | null;
  schemeId?: string | null;
}

interface SalesOrder {
  id: string;
  orderNumber: string;
  customerId?: string | null;
  customerName?: string | null;
  status: SOStatus;
  source: string;
  externalId?: string | null;
  notes?: string | null;
  salesOrder?: string | null;
  subtotal: string;
  freight: string;
  discount: string;
  total: string;
  convertedInvoiceId?: string | null;
  createdAt: string;
  updatedAt: string;
  lineItems?: LineItem[];
}

const STATUS_COLORS: Record<SOStatus, string> = {
  pending: "bg-yellow-100 text-yellow-800 border-yellow-200",
  confirmed: "bg-blue-100 text-blue-800 border-blue-200",
  converted: "bg-green-100 text-green-800 border-green-200",
  cancelled: "bg-red-100 text-red-800 border-red-200",
};

function StatusBadge({ status }: { status: SOStatus }) {
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${STATUS_COLORS[status]}`}
    >
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

const emptyLineItem = (): LineItem => ({
  description: "",
  quantity: 1,
  unitPrice: "0",
  lineTotal: "0",
  productId: null,
  productCode: null,
});

export default function SalesOrders() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [viewOrder, setViewOrder] = useState<SalesOrder | null>(null);
  const [editOrder, setEditOrder] = useState<SalesOrder | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SalesOrder | null>(null);
  const [convertTarget, setConvertTarget] = useState<SalesOrder | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [seriesSyncWarning, setSeriesSyncWarning] = useState<{
    id: string; message: string;
  } | null>(null);

  const canCreate = user?.role !== "viewer";
  const canEdit = !!user;
  const canDelete = ["super_admin", "admin"].includes(user?.role || "");
  const canConvert = !!user;

  // Form state for create/edit
  const [formCustomerId, setFormCustomerId] = useState("");
  const [formCustomerName, setFormCustomerName] = useState("");
  const [formCustomerCategory, setFormCustomerCategory] = useState<string | null>(null);
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [productSearchOpenIdx, setProductSearchOpenIdx] = useState<number | null>(null);
  const [formStatus, setFormStatus] = useState<SOStatus>("pending");
  const [formPO, setFormPO] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formDate, setFormDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [formFreight, setFormFreight] = useState("0");
  const [formDiscount, setFormDiscount] = useState("0");
  const [formLineItems, setFormLineItems] = useState<LineItem[]>([emptyLineItem()]);
  const [manualFreeItems, setManualFreeItems] = useState<LineItem[]>([]);
  const [schemePendingSelections, setSchemePendingSelections] = useState<{
    [schemeId: string]: { productId: string; quantity: number };
  }>({});
  const [lineItemCategoryFilter, setLineItemCategoryFilter] = useState("__all__");

  const { data: orders = [], isLoading, refetch } = useQuery<SalesOrder[]>({
    queryKey: ["/api/sales-orders"],
  });

  const { data: customers = [] } = useQuery<Customer[]>({
    queryKey: ["/api/customers"],
  });

  const { data: products = [] } = useQuery<Product[]>({
    queryKey: ["/api/products"],
  });

  const { data: schemes = [] } = useQuery<any[]>({
    queryKey: ["/api/schemes"],
  });

  const { data: customerEligibility, isLoading: eligibilityLoading } = useQuery<{
    blocked: boolean;
    maxOverdueDays: number;
    message: string | null;
  }>({
    queryKey: [
      "/api/customers",
      formCustomerId,
      "transaction-eligibility",
    ],
    enabled: createOpen && !editOrder && !!formCustomerId,
    staleTime: 0,
    refetchOnMount: "always",
  });
  const isCustomerCreditBlocked =
    createOpen && !editOrder && customerEligibility?.blocked === true;

  // Price rules for the currently selected customer's category
  const { data: priceRulesForCategory = [] } = useQuery<any[]>({
    queryKey: ["/api/price-rules/category", formCustomerCategory],
    enabled: !!formCustomerCategory,
  });

  const createMutation = useMutation({
    mutationFn: async (data: any) => {
      const response = await apiRequest("POST", "/api/sales-orders", data);
      return response.json();
    },
    onSuccess: (created: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/sales-orders"] });
      setCreateOpen(false);
      resetForm();
      if (created.seriesSync?.success === false) {
        setSeriesSyncWarning({ id: created.id, message: created.seriesSync.message });
      }
      toast({ title: `Sales order ${created.orderNumber} created` });
    },
    onError: (error) => toast({
      title: "Failed to create sales order",
      description: requestErrorMessage(error),
      variant: "destructive",
    }),
  });

  const syncSeriesMutation = useMutation({
    mutationFn: (id: string) => apiRequest("POST", `/api/sales-orders/${id}/sync-series`, {}),
    onSuccess: () => {
      setSeriesSyncWarning(null);
      toast({ title: "Shared SO series synchronized" });
    },
    onError: (error) => toast({
      title: "Order is saved; series sync needs a retry",
      description: requestErrorMessage(error),
      variant: "destructive",
    }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) =>
      apiRequest("PUT", `/api/sales-orders/${id}`, data),
    onSuccess: (_: any, variables: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/sales-orders"] });
      queryClient.invalidateQueries({ queryKey: [`/api/sales-orders/${variables.id}`] });
      setEditOrder(null);
      resetForm();
      toast({ title: "Sales order updated" });
    },
    onError: () => toast({ title: "Failed to update sales order", variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/sales-orders/${id}`),
    onSuccess: (_: any, id: string) => {
      queryClient.invalidateQueries({ queryKey: ["/api/sales-orders"] });
      queryClient.invalidateQueries({ queryKey: [`/api/sales-orders/${id}`] });
      setDeleteTarget(null);
      toast({ title: "Sales order deleted" });
    },
    onError: () => toast({ title: "Failed to delete sales order", variant: "destructive" }),
  });

  const convertMutation = useMutation({
    mutationFn: (id: string) => apiRequest("POST", `/api/sales-orders/${id}/convert`, {}),
    onSuccess: async (res: any, id: string) => {
      const data = await res.json();
      queryClient.invalidateQueries({ queryKey: ["/api/sales-orders"] });
      queryClient.invalidateQueries({ queryKey: [`/api/sales-orders/${id}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/invoices"] });
      setConvertTarget(null);
      toast({
        title: `Converted to Invoice #${data.invoiceNumber}`,
        description: "Sales order converted successfully.",
      });
    },
    onError: () => toast({ title: "Failed to convert sales order", variant: "destructive" }),
  });

  function resetForm() {
    setFormCustomerId("");
    setFormCustomerName("");
    setFormCustomerCategory(null);
    setFormStatus("pending");
    setFormPO("");
    setFormNotes("");
    setFormDate(new Date().toISOString().split("T")[0]);
    setFormFreight("0");
    setFormDiscount("0");
    setFormLineItems([emptyLineItem()]);
    setManualFreeItems([]);
    setSchemePendingSelections({});
    setLineItemCategoryFilter("__all__");
  }

  function openCreate() {
    resetForm();
    setCreateOpen(true);
  }

  async function openEdit(order: SalesOrder) {
    setEditLoading(true);
    try {
      const res = await apiRequest("GET", `/api/sales-orders/${order.id}`);
      const fullOrder: SalesOrder = await res.json();
      setFormCustomerId(fullOrder.customerId || "");
      setFormCustomerName(fullOrder.customerName || "");
      // Resolve category from the customer list so price rules load correctly
      const editCustomer = customers.find((c) => c.id === fullOrder.customerId);
      setFormCustomerCategory(editCustomer?.customerCategory || null);
      setFormStatus(fullOrder.status);
      setFormPO(fullOrder.salesOrder || "");
      setFormNotes(fullOrder.notes || "");
      setFormDate(fullOrder.orderDate ? fullOrder.orderDate.split("T")[0] : new Date().toISOString().split("T")[0]);
      setFormFreight(fullOrder.freight || "0");
      setFormDiscount(fullOrder.discount || "0");
      const hydratedItems = (fullOrder.lineItems || []).map((li) => {
        if (li.productId && (!li.netWeightKgs || parseFloat(li.netWeightKgs) === 0) && (!li.grossWeightKgs || parseFloat(li.grossWeightKgs) === 0)) {
          const product = products.find((p) => p.id === li.productId);
          if (product) {
            return {
              ...li,
              netWeightKgs: product.netWeight || li.netWeightKgs,
              grossWeightKgs: product.grossWeight || li.grossWeightKgs,
            };
          }
        }
        return { ...li };
      });
      const regularItems = hydratedItems.filter((li) => !li.isFreeFromScheme);
      const savedFreeItems = hydratedItems.filter((li) => li.isFreeFromScheme);
      // Product-specific active schemes auto-compute from regularItems; keep all other free items in manualFreeItems
      const manualSaved = savedFreeItems.filter((li) => {
        const matchedAuto = schemes.find(
          (s: any) => s.id === li.schemeId && s.productId && s.isActive && s.productId === li.productId
        );
        return !matchedAuto;
      });
      setFormLineItems(regularItems.length > 0 ? regularItems : [emptyLineItem()]);
      setManualFreeItems(manualSaved);
      setSchemePendingSelections({});
      setEditOrder(fullOrder);
    } catch {
      toast({ title: "Failed to load sales order details", variant: "destructive" });
    } finally {
      setEditLoading(false);
    }
  }

  function calcTotals() {
    const subtotal = formLineItems.reduce((sum, li) => sum + parseFloat(li.lineTotal || "0"), 0);
    const total = subtotal + parseFloat(formFreight || "0") - parseFloat(formDiscount || "0");
    return { subtotal: subtotal.toFixed(2), total: Math.max(0, total).toFixed(2) };
  }

  function updateLineItem(index: number, field: keyof LineItem, value: string | number | null) {
    setFormLineItems((prev) => {
      const updated = [...prev];
      const item = { ...updated[index], [field]: value };
      if (field === "quantity" || field === "unitPrice") {
        const qty = field === "quantity" ? Number(value) : Number(item.quantity);
        const price = field === "unitPrice" ? String(value) : item.unitPrice;
        item.lineTotal = (qty * parseFloat(price || "0")).toFixed(2);
      }
      updated[index] = item;
      return updated;
    });
  }

  // Returns the custom price for a product based on the selected customer's category,
  // or null if no price rule exists (caller falls back to inventory price).
  function getPriceRulePrice(productId: string): number | null {
    if (!formCustomerCategory || !priceRulesForCategory.length) return null;
    const rule = priceRulesForCategory.find((r: any) => r.productId === productId);
    return rule ? parseFloat(rule.customPrice) : null;
  }

  function selectProduct(index: number, productId: string) {
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    setFormLineItems((prev) => {
      const updated = [...prev];
      const item = { ...updated[index] };
      item.productId = productId;
      item.description = product.name;
      item.productCode = product.itemCode || null;
      item.packingSize = product.packingSize || null;
      item.category = product.category || null;
      item.cartoonBarcode = product.cartoonBarcode || null;
      item.netWeightKgs = product.netWeight || null;
      item.grossWeightKgs = product.grossWeight || null;
      // Use price rule if available for this customer's category, otherwise fall back to inventory
      const priceRulePrice = getPriceRulePrice(productId);
      item.unitPrice = priceRulePrice !== null
        ? String(priceRulePrice)
        : (product.salesPrice || product.basePrice || "0");
      item.lineTotal = (Number(item.quantity) * parseFloat(item.unitPrice)).toFixed(2);
      updated[index] = item;
      return updated;
    });
  }

  function getAutoProductSchemeItem(item: LineItem): LineItem | null {
    if (!item.productId || !schemes.length) return null;
    const qty = Number(item.quantity) || 0;
    const applicableScheme = schemes.find(
      (s: any) => s.productId === item.productId && s.isActive && qty >= s.buyQuantity
    );
    if (!applicableScheme) return null;
    const freeQty = Math.floor(qty / applicableScheme.buyQuantity) * applicableScheme.freeQuantity;
    if (freeQty <= 0) return null;
    const product = products.find((p) => p.id === item.productId);
    return {
      productId: item.productId,
      description: `${item.description || product?.name || "Item"} & ${applicableScheme.name}`,
      quantity: freeQty,
      unitPrice: "0",
      lineTotal: "0",
      productCode: item.productCode || product?.itemCode || null,
      cartoonBarcode: item.cartoonBarcode || product?.cartoonBarcode || null,
      packingSize: item.packingSize || product?.packingSize || null,
      category: item.category || product?.category || null,
      netWeightKgs: item.netWeightKgs || product?.netWeight || null,
      grossWeightKgs: item.grossWeightKgs || product?.grossWeight || null,
      isFreeFromScheme: true,
      schemeId: applicableScheme.id,
    };
  }

  function calculateTotalPaidQuantity(): number {
    return formLineItems.reduce((sum, li) => {
      if (li.productId) {
        return sum + (Number(li.quantity) || 0);
      }
      return sum;
    }, 0);
  }

  function getUsedFreeQuantity(schemeId: string): number {
    return manualFreeItems
      .filter((item) => item.schemeId === schemeId)
      .reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  }

  function addManualFreeItem(productId: string, schemeId: string, quantity: number) {
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    const newFreeItem: LineItem = {
      productId: product.id,
      description: product.name,
      quantity,
      unitPrice: "0",
      lineTotal: "0",
      productCode: product.itemCode || null,
      cartoonBarcode: product.cartoonBarcode || null,
      packingSize: product.packingSize || null,
      category: product.category || null,
      netWeightKgs: product.netWeight || null,
      grossWeightKgs: product.grossWeight || null,
      isFreeFromScheme: true,
      schemeId,
    };
    setManualFreeItems((prev) => [...prev, newFreeItem]);
    setSchemePendingSelections((prev) => {
      const updated = { ...prev };
      delete updated[schemeId];
      return updated;
    });
  }

  function removeManualFreeItem(index: number) {
    setManualFreeItems((prev) => prev.filter((_, i) => i !== index));
  }

  const activeQuantitySchemes = schemes.filter((s: any) => s.isActive && !s.productId);
  const totalPaidQuantity = calculateTotalPaidQuantity();
  const hasExcessFreeItems = activeQuantitySchemes.some((scheme: any) => {
    const earned = Math.floor(totalPaidQuantity / scheme.buyQuantity) * scheme.freeQuantity;
    return getUsedFreeQuantity(scheme.id) > earned;
  });

  function getAllEffectiveLineItems(): LineItem[] {
    const combined: LineItem[] = [];
    for (const li of formLineItems) {
      if (!li.description.trim()) continue;
      combined.push({ ...li, isFreeFromScheme: false, schemeId: null });
      const autoFree = getAutoProductSchemeItem(li);
      if (autoFree) combined.push(autoFree);
    }
    for (const freeItem of manualFreeItems) {
      if (!freeItem.description.trim()) continue;
      combined.push({
        ...freeItem,
        unitPrice: "0",
        lineTotal: "0",
        isFreeFromScheme: true,
        schemeId: freeItem.schemeId || null,
      });
    }
    return combined;
  }

  function buildPayload() {
    const { subtotal, total } = calcTotals();
    const customerId = formCustomerId || null;
    const customer = customers.find((c) => c.id === formCustomerId);
    const customerName = formCustomerName || (customer?.name ?? null);
    return {
      order: {
        customerId,
        customerName,
        status: formStatus,
        salesOrder: formPO || null,
        orderDate: formDate || null,
        notes: formNotes || null,
        freight: formFreight || "0",
        discount: formDiscount || "0",
        subtotal,
        total,
      },
      lineItems: getAllEffectiveLineItems(),
    };
  }

  const filtered = orders.filter((o) => {
    const matchesStatus = statusFilter === "all" || o.status === statusFilter;
    const q = search.toLowerCase();
    const matchesSearch =
      !q ||
      o.orderNumber.toLowerCase().includes(q) ||
      (o.customerName || "").toLowerCase().includes(q) ||
      (customers.find((c) => c.id === o.customerId)?.name || "").toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const counts = {
    all: orders.length,
    pending: orders.filter((o) => o.status === "pending").length,
    confirmed: orders.filter((o) => o.status === "confirmed").length,
    converted: orders.filter((o) => o.status === "converted").length,
    cancelled: orders.filter((o) => o.status === "cancelled").length,
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      {seriesSyncWarning && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-amber-900">
          <p className="text-sm">{seriesSyncWarning.message}</p>
          <Button
            variant="outline"
            disabled={syncSeriesMutation.isPending}
            onClick={() => syncSeriesMutation.mutate(seriesSyncWarning.id)}
          >
            {syncSeriesMutation.isPending ? "Syncing..." : "Retry series sync"}
          </Button>
        </div>
      )}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <ShoppingCart className="h-6 w-6" />
            Sales Orders
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Manage and convert sales orders into invoices
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            <RefreshCw className="h-4 w-4 mr-1" />
            Refresh
          </Button>
          {canCreate && (
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4 mr-1" />
              New Sales Order
            </Button>
          )}
        </div>
      </div>

      {/* Stats strip */}
      <div className="flex flex-wrap gap-2 mb-4">
        {(["all", "pending", "confirmed", "converted", "cancelled"] as const).map((s) => (
          <button
            key={s}
            onClick={() => setStatusFilter(s)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
              statusFilter === s
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background border-border text-muted-foreground hover:border-primary/50"
            }`}
          >
            {s === "all" ? "All" : s.charAt(0).toUpperCase() + s.slice(1)}{" "}
            <span className="ml-1 opacity-70">({counts[s]})</span>
          </button>
        ))}
      </div>

      {/* Search */}
      <div className="relative mb-4">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder="Search by order number or customer..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-muted-foreground">Loading...</div>
          ) : filtered.length === 0 ? (
            <div className="p-12 text-center">
              <ShoppingCart className="h-10 w-10 text-muted-foreground mx-auto mb-3 opacity-40" />
              <p className="text-muted-foreground text-sm">
                {orders.length === 0
                  ? "No sales orders yet. Create your first one or sync from a third-party app."
                  : "No orders match your filter."}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/40">
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Order #</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Customer</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Status</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Source</th>
                    <th className="text-right px-4 py-3 font-medium text-muted-foreground">Total</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Date</th>
                    <th className="text-right px-4 py-3 font-medium text-muted-foreground">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((order) => {
                    const customer = customers.find((c) => c.id === order.customerId);
                    const displayName = customer?.name || order.customerName || "—";
                    return (
                      <tr key={order.id} className="border-b last:border-0 hover:bg-muted/20 transition-colors">
                        <td className="px-4 py-3 font-mono font-medium">{order.orderNumber}</td>
                        <td className="px-4 py-3 text-foreground">{displayName}</td>
                        <td className="px-4 py-3">
                          <StatusBadge status={order.status} />
                        </td>
                        <td className="px-4 py-3">
                          {order.source === "api" ? (
                            <span className="inline-flex items-center gap-1 text-xs text-blue-600">
                              <Globe className="h-3 w-3" />
                              API
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">Manual</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-medium">
                          ${parseFloat(order.total || "0").toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-muted-foreground text-xs">
                          {formatDateMMDDYYYY(order.createdAt)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0"
                              title="View"
                              onClick={() => setLocation(`/sales-orders/${order.id}`)}
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </Button>
                            {canEdit && order.status !== "converted" && order.status !== "cancelled" && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0"
                                title="Edit"
                                onClick={() => openEdit(order)}
                              >
                                <Edit className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {canConvert && order.status !== "converted" && order.status !== "cancelled" && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0 text-green-600 hover:text-green-700 hover:bg-green-50"
                                title="Convert to Invoice"
                                onClick={() => setConvertTarget(order)}
                              >
                                <ArrowRight className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {order.status === "converted" && order.convertedInvoiceId && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs text-green-600"
                                title="View Invoice"
                                onClick={() => setLocation(`/invoices/${order.convertedInvoiceId}`)}
                              >
                                <CheckCircle className="h-3 w-3 mr-1" />
                                Invoice
                              </Button>
                            )}
                            {canDelete && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0 text-destructive hover:text-destructive hover:bg-destructive/10"
                                title="Delete"
                                onClick={() => setDeleteTarget(order)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── View Dialog ── */}
      <Dialog open={!!viewOrder} onOpenChange={(o) => !o && setViewOrder(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5" />
              Sales Order {viewOrder?.orderNumber}
            </DialogTitle>
            <DialogDescription>
              {viewOrder && (
                <div className="flex items-center gap-2 mt-1">
                  <StatusBadge status={viewOrder.status} />
                  {viewOrder.source === "api" && (
                    <span className="inline-flex items-center gap-1 text-xs text-blue-600">
                      <Globe className="h-3 w-3" />
                      From external API
                    </span>
                  )}
                </div>
              )}
            </DialogDescription>
          </DialogHeader>
          {viewOrder && <OrderDetail order={viewOrder} customers={customers} products={products} />}
          <DialogFooter className="flex-col sm:flex-row gap-2">
            {canConvert &&
              viewOrder?.status !== "converted" &&
              viewOrder?.status !== "cancelled" && (
                <Button
                  className="gap-2"
                  onClick={() => {
                    setConvertTarget(viewOrder);
                    setViewOrder(null);
                  }}
                >
                  <ArrowRight className="h-4 w-4" />
                  Convert to Invoice
                </Button>
              )}
            {viewOrder?.status === "converted" && viewOrder.convertedInvoiceId && (
              <Button
                variant="outline"
                onClick={() => setLocation(`/invoices/${viewOrder.convertedInvoiceId}`)}
              >
                <CheckCircle className="h-4 w-4 mr-2 text-green-600" />
                View Invoice
              </Button>
            )}
            <Button variant="outline" onClick={() => setViewOrder(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Create / Edit Dialog ── */}
      <Dialog
        open={createOpen || !!editOrder}
        onOpenChange={(o) => {
          if (!o) {
            setCreateOpen(false);
            setEditOrder(null);
            resetForm();
          }
        }}
      >
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editOrder ? `Edit Sales Order ${editOrder.orderNumber}` : "New Sales Order"}
            </DialogTitle>
            {!editOrder && (
              <DialogDescription>
                The SO number is assigned automatically from the shared series when you create the order. Customer PO is a separate reference.
              </DialogDescription>
            )}
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              {/* Customer */}
              <div className="space-y-1.5">
                <Label>Customer</Label>
                <Popover open={customerSearchOpen} onOpenChange={setCustomerSearchOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      role="combobox"
                      className="w-full justify-between font-normal"
                    >
                      <span className="truncate">
                        {formCustomerId
                          ? customers.find((c) => c.id === formCustomerId)?.name ?? "— No customer —"
                          : "— No customer —"}
                      </span>
                      <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[300px] p-0" align="start">
                    <Command>
                      <CommandInput placeholder="Search customer..." />
                      <CommandList>
                        <CommandEmpty>No customer found.</CommandEmpty>
                        <CommandGroup>
                          <CommandItem
                            value="__none__"
                            onSelect={() => {
                              setFormCustomerId("");
                              setFormCustomerCategory(null);
                              setCustomerSearchOpen(false);
                            }}
                          >
                            <Check className={`mr-2 h-4 w-4 ${!formCustomerId ? "opacity-100" : "opacity-0"}`} />
                            — No customer —
                          </CommandItem>
                          {customers
                            .filter((c) => c.type === "customer" && c.isActive)
                            .map((c) => (
                              <CommandItem
                                key={c.id}
                                value={c.name}
                                onSelect={() => {
                                  setFormCustomerId(c.id);
                                  setFormCustomerCategory(c.customerCategory || null);
                                  setCustomerSearchOpen(false);
                                }}
                              >
                                <Check className={`mr-2 h-4 w-4 ${formCustomerId === c.id ? "opacity-100" : "opacity-0"}`} />
                                {c.name}
                              </CommandItem>
                            ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
                {isCustomerCreditBlocked && (
                  <p
                    className="text-sm font-medium text-red-600"
                    data-testid="customer-credit-hold-message"
                  >
                    {customerEligibility?.message || OVERDUE_CREDIT_HOLD_MESSAGE}
                  </p>
                )}
              </div>

              {/* Customer name fallback */}
              {!formCustomerId && (
                <div className="space-y-1.5">
                  <Label>Customer Name (if not in list)</Label>
                  <Input
                    placeholder="e.g. Acme Corp"
                    value={formCustomerName}
                    onChange={(e) => setFormCustomerName(e.target.value)}
                  />
                </div>
              )}

              {/* Order Date */}
              <div className="space-y-1.5">
                <Label>Order Date</Label>
                <Input
                  type="date"
                  value={formDate}
                  onChange={(e) => setFormDate(e.target.value)}
                />
              </div>

              {/* Status */}
              <div className="space-y-1.5">
                <Label>Status</Label>
                <Select value={formStatus} onValueChange={(v) => setFormStatus(v as SOStatus)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="confirmed">Confirmed</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* PO */}
              <div className="space-y-1.5">
                <Label>Sales Order</Label>
                <Input placeholder="Optional" value={formPO} onChange={(e) => setFormPO(e.target.value)} />
              </div>
            </div>

            {/* Notes */}
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea
                placeholder="Optional notes..."
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                rows={2}
              />
            </div>

            <Separator />

            {/* Line Items */}
            <div>
              {/* Header row */}
              <div className="flex items-center justify-between mb-3">
                <span className="text-sm font-semibold">Invoice Items</span>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">Filter by Category:</span>
                  <Select
                    value={lineItemCategoryFilter}
                    onValueChange={setLineItemCategoryFilter}
                  >
                    <SelectTrigger className="h-8 w-32 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all__">All</SelectItem>
                      {Array.from(new Set(products.map((p) => p.category).filter(Boolean))).map((cat) => (
                        <SelectItem key={cat!} value={cat!}>{cat}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Column headers */}
              <div className="grid grid-cols-[2fr_2fr_80px_100px_100px_36px] gap-2 mb-1 px-1">
                <span className="text-xs text-muted-foreground font-medium">Product</span>
                <span className="text-xs text-muted-foreground font-medium">Description</span>
                <span className="text-xs text-muted-foreground font-medium">Qty</span>
                <span className="text-xs text-muted-foreground font-medium">Rate</span>
                <span className="text-xs text-muted-foreground font-medium">Amount</span>
                <span />
              </div>

              {/* Rows */}
              <div className="space-y-1.5">
                {formLineItems.map((item, idx) => {
                  const filteredProducts = lineItemCategoryFilter === "__all__"
                    ? products
                    : products.filter((p) => p.category === lineItemCategoryFilter);
                  const selectedProduct = item.productId ? products.find((p) => p.id === item.productId) : null;
                  const schemeDesc = selectedProduct?.schemeDescription?.trim() || null;
                  return (
                    <div key={idx} className="space-y-1">
                    <div
                      className="grid grid-cols-[2fr_2fr_80px_100px_100px_36px] gap-2 items-center"
                    >
                      {/* Product */}
                      <Popover
                        open={productSearchOpenIdx === idx}
                        onOpenChange={(open) => setProductSearchOpenIdx(open ? idx : null)}
                      >
                        <PopoverTrigger asChild>
                          <Button
                            variant="outline"
                            role="combobox"
                            className="h-9 w-full justify-between font-normal text-xs px-2"
                          >
                            <span className="truncate">
                              {item.productId
                                ? (() => { const p = products.find((p) => p.id === item.productId); return p ? `${p.name}${p.itemCode ? ` (${p.itemCode})` : ""}` : "Select Product"; })()
                                : "Select Product"}
                            </span>
                            <ChevronsUpDown className="ml-1 h-3 w-3 shrink-0 opacity-50" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[280px] p-0" align="start">
                          <Command>
                            <CommandInput placeholder="Search product..." className="text-xs" />
                            <CommandList>
                              <CommandEmpty>No product found.</CommandEmpty>
                              <CommandGroup>
                                <CommandItem
                                  value="__none__"
                                  onSelect={() => {
                                    updateLineItem(idx, "productId", null);
                                    setProductSearchOpenIdx(null);
                                  }}
                                >
                                  <Check className={`mr-2 h-3 w-3 ${!item.productId ? "opacity-100" : "opacity-0"}`} />
                                  Select Product
                                </CommandItem>
                                {filteredProducts.map((p) => (
                                  <CommandItem
                                    key={p.id}
                                    value={`${p.name} ${p.itemCode ?? ""}`}
                                    onSelect={() => {
                                      selectProduct(idx, p.id);
                                      setProductSearchOpenIdx(null);
                                    }}
                                  >
                                    <Check className={`mr-2 h-3 w-3 ${item.productId === p.id ? "opacity-100" : "opacity-0"}`} />
                                    {p.name} {p.itemCode ? `(${p.itemCode})` : ""}
                                  </CommandItem>
                                ))}
                              </CommandGroup>
                            </CommandList>
                          </Command>
                        </PopoverContent>
                      </Popover>

                      {/* Description */}
                      <Input
                        className="h-9 text-xs"
                        placeholder="Description"
                        value={item.description}
                        onChange={(e) => updateLineItem(idx, "description", e.target.value)}
                      />

                      {/* Qty */}
                      <Input
                        type="number"
                        min={1}
                        className="h-9 text-xs text-center"
                        value={item.quantity}
                        onChange={(e) => updateLineItem(idx, "quantity", parseInt(e.target.value) || 1)}
                      />

                      {/* Rate */}
                      <Input
                        type="number"
                        step="0.01"
                        min={0}
                        className="h-9 text-xs"
                        value={item.unitPrice}
                        onChange={(e) => updateLineItem(idx, "unitPrice", e.target.value)}
                      />

                      {/* Amount */}
                      <div className="h-9 flex items-center justify-center px-2 bg-muted rounded-md text-xs font-medium border border-border">
                        ${parseFloat(item.lineTotal || "0").toFixed(2)}
                      </div>

                      {/* Delete */}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-9 w-9 p-0 text-destructive hover:text-destructive hover:bg-destructive/10"
                        onClick={() =>
                          setFormLineItems((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    {schemeDesc && (
                      <div className="px-3 py-2 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-md">
                        <div className="text-[10px] font-semibold text-blue-500 dark:text-blue-400 uppercase tracking-wide mb-0.5">
                          Scheme Description
                        </div>
                        <div className="text-xs text-blue-700 dark:text-blue-300">{schemeDesc}</div>
                      </div>
                    )}
                    {(() => {
                      const autoFree = getAutoProductSchemeItem(item);
                      if (!autoFree) return null;
                      return (
                        <div className="flex items-center justify-between px-3 py-2 bg-green-50 dark:bg-green-950/20 border border-green-200 dark:border-green-800 rounded-md">
                          <div className="flex items-center gap-2 text-xs text-green-800 dark:text-green-300">
                            <Gift className="h-3.5 w-3.5 text-green-600" />
                            <span className="font-medium">{autoFree.description}</span>
                            <Badge variant="secondary" className="text-[10px] bg-green-100 text-green-800">
                              FREE
                            </Badge>
                          </div>
                          <span className="text-xs font-semibold text-green-700 dark:text-green-300">
                            Qty: {autoFree.quantity} ($0.00)
                          </span>
                        </div>
                      );
                    })()}
                    </div>
                  );
                })}
              </div>

              {/* Add Item button */}
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => setFormLineItems((prev) => [...prev, emptyLineItem()])}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                Add Item
              </Button>

              {/* Quantity-Based Promotional Schemes */}
              {activeQuantitySchemes.length > 0 && (
                <div className="bg-primary/10 border border-primary/20 rounded-lg p-4 mt-4">
                  <div className="flex items-center gap-2 mb-3">
                    <Gift className="text-primary h-5 w-5" />
                    <h3 className="text-sm font-semibold text-primary">
                      Quantity-Based Promotional Schemes
                    </h3>
                  </div>
                  <div className="mb-3 text-xs">
                    <span className="font-medium text-foreground">Total Quantity: </span>
                    <span className="text-sm font-bold text-primary">{totalPaidQuantity}</span>
                  </div>

                  {activeQuantitySchemes.map((scheme: any) => {
                    const timesTriggered = Math.floor(totalPaidQuantity / scheme.buyQuantity);
                    const freeQuantityEarned = timesTriggered * scheme.freeQuantity;
                    const isTriggered = timesTriggered > 0;
                    const usedQty = getUsedFreeQuantity(scheme.id);
                    const remaining = freeQuantityEarned - usedQty;
                    const schemeManualItems = manualFreeItems
                      .map((item, index) => ({ item, index }))
                      .filter(({ item }) => item.schemeId === scheme.id);
                    const eligibleProducts = products
                      .filter((p) => {
                        if (scheme.productIds && scheme.productIds.length > 0) {
                          return scheme.productIds.includes(p.id);
                        }
                        return true;
                      })
                      .slice()
                      .sort((a, b) =>
                        (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base" })
                      );

                    return (
                      <div
                        key={scheme.id}
                        className="border border-border rounded-lg p-3 mb-3 last:mb-0 bg-background"
                      >
                        <div className="flex items-center justify-between mb-2">
                          <div>
                            <div className="text-sm font-semibold text-foreground">{scheme.name}</div>
                            <div className="text-xs text-muted-foreground">
                              Buy {scheme.buyQuantity} Get {scheme.freeQuantity} Free
                            </div>
                          </div>
                          {isTriggered && (
                            <div className="text-xs font-bold text-accent">
                              {freeQuantityEarned} Free Items Available
                            </div>
                          )}
                        </div>

                        {isTriggered && (
                          <div className="mt-2 space-y-2">
                            <div className="text-xs text-muted-foreground">
                              Available: {Math.max(0, remaining)} of {freeQuantityEarned} free items
                            </div>

                            {remaining > 0 && (
                              <div className="grid grid-cols-12 gap-2">
                                <div className="col-span-6">
                                  <Select
                                    value={schemePendingSelections[scheme.id]?.productId || ""}
                                    onValueChange={(productId) => {
                                      setSchemePendingSelections((prev) => ({
                                        ...prev,
                                        [scheme.id]: {
                                          productId,
                                          quantity: prev[scheme.id]?.quantity || 1,
                                        },
                                      }));
                                    }}
                                  >
                                    <SelectTrigger className="h-8 text-xs">
                                      <SelectValue placeholder="Select Product" />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {eligibleProducts.map((p) => (
                                        <SelectItem key={p.id} value={p.id}>
                                          {p.name}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>
                                <div className="col-span-3">
                                  <Input
                                    type="number"
                                    min={1}
                                    max={remaining}
                                    value={schemePendingSelections[scheme.id]?.quantity || 1}
                                    onChange={(e) => {
                                      const quantity = parseInt(e.target.value) || 1;
                                      setSchemePendingSelections((prev) => ({
                                        ...prev,
                                        [scheme.id]: {
                                          productId: prev[scheme.id]?.productId || "",
                                          quantity,
                                        },
                                      }));
                                    }}
                                    placeholder="Qty"
                                    className="h-8 text-xs"
                                  />
                                </div>
                                <div className="col-span-3">
                                  <Button
                                    type="button"
                                    size="sm"
                                    className="h-8 w-full text-xs"
                                    onClick={() => {
                                      const pending = schemePendingSelections[scheme.id];
                                      if (pending?.productId && pending?.quantity > 0) {
                                        if (pending.quantity <= remaining) {
                                          addManualFreeItem(pending.productId, scheme.id, pending.quantity);
                                        } else {
                                          toast({
                                            title: "Invalid Quantity",
                                            description: `Only ${remaining} items remaining`,
                                            variant: "destructive",
                                          });
                                        }
                                      }
                                    }}
                                  >
                                    <Plus className="h-3.5 w-3.5 mr-1" />
                                    Add
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {!isTriggered && (
                          <div className="text-xs text-muted-foreground mt-1">
                            Add {scheme.buyQuantity - (totalPaidQuantity % scheme.buyQuantity)} more items to trigger this scheme
                          </div>
                        )}

                        {remaining < 0 && (
                          <p className="text-xs font-medium text-destructive mt-2">
                            Selected free items ({usedQty}) exceed earned free items ({freeQuantityEarned}). Please remove excess items.
                          </p>
                        )}

                        {schemeManualItems.length > 0 && (
                          <div className="space-y-1 mt-2">
                            <div className="text-xs font-medium text-foreground">
                              Selected Free Items:
                            </div>
                            {schemeManualItems.map(({ item: freeItem, index }) => (
                              <div
                                key={index}
                                className="flex items-center justify-between bg-accent/10 rounded px-2 py-1.5"
                              >
                                <div className="flex items-center gap-2">
                                  <Gift className="text-accent h-3.5 w-3.5" />
                                  <span className="text-xs font-medium">{freeItem.description}</span>
                                  <span className="text-xs text-muted-foreground">x{freeItem.quantity}</span>
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => removeManualFreeItem(index)}
                                  className="h-5 px-1 text-destructive hover:text-destructive"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <Separator />

            {/* Totals */}
            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label>Freight ($)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={formFreight}
                  onChange={(e) => setFormFreight(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Discount ($)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={formDiscount}
                  onChange={(e) => setFormDiscount(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Total</Label>
                <div className="h-10 flex items-center px-3 bg-muted rounded-md font-bold text-lg">
                  ${calcTotals().total}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4 mt-3">
              {(() => {
                const effectiveItems = getAllEffectiveLineItems();
                const allItemsForDisplay = effectiveItems.length > 0 ? effectiveItems : formLineItems;
                return (
                  <>
                    <div className="space-y-1.5">
                      <Label>Total Qty</Label>
                      <div className="h-10 flex items-center px-3 bg-muted rounded-md font-semibold">
                        {allItemsForDisplay.reduce((sum, li) => sum + (Number(li.quantity) || 0), 0)}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Net Weight LBS</Label>
                      <div className="h-10 flex items-center px-3 bg-muted rounded-md font-semibold">
                        {allItemsForDisplay.reduce((sum, li) => sum + (parseFloat(li.netWeightKgs || "0")) * (Number(li.quantity) || 0), 0).toFixed(0)} LBS
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Gross Weight LBS</Label>
                      <div className="h-10 flex items-center px-3 bg-muted rounded-md font-semibold">
                        {allItemsForDisplay.reduce((sum, li) => sum + (parseFloat(li.grossWeightKgs || "0")) * (Number(li.quantity) || 0), 0).toFixed(0)} LBS
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setCreateOpen(false);
                setEditOrder(null);
                resetForm();
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={
                createMutation.isPending ||
                updateMutation.isPending ||
                hasExcessFreeItems ||
                (!editOrder && (eligibilityLoading || isCustomerCreditBlocked))
              }
              onClick={() => {
                const payload = buildPayload();
                if (editOrder) {
                  updateMutation.mutate({ id: editOrder.id, data: payload });
                } else if (!isCustomerCreditBlocked) {
                  createMutation.mutate(payload);
                }
              }}
            >
              {createMutation.isPending || updateMutation.isPending
                ? "Saving..."
                : editOrder
                ? "Save Changes"
                : "Create Sales Order"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Convert Confirmation ── */}
      <AlertDialog open={!!convertTarget} onOpenChange={(o) => !o && setConvertTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <ArrowRight className="h-5 w-5 text-green-600" />
              Convert to Invoice
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will create a new AR invoice from sales order{" "}
              <strong>{convertTarget?.orderNumber}</strong> and mark the order as converted. This
              action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-green-600 hover:bg-green-700"
              onClick={() => convertTarget && convertMutation.mutate(convertTarget.id)}
              disabled={convertMutation.isPending}
            >
              {convertMutation.isPending ? "Converting..." : "Convert to Invoice"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Delete Confirmation ── */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Sales Order</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete order{" "}
              <strong>{deleteTarget?.orderNumber}</strong>? This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
              disabled={deleteMutation.isPending}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function OrderDetail({ order, customers, products }: { order: SalesOrder; customers: Customer[]; products: Product[] }) {
  const customer = customers.find((c) => c.id === order.customerId);
  const displayName = customer?.name || order.customerName || "—";

  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="text-muted-foreground text-xs">Customer</p>
          <p className="font-medium">{displayName}</p>
        </div>
        <div>
          <p className="text-muted-foreground text-xs">Sales Order</p>
          <p className="font-medium">{order.salesOrder || "—"}</p>
        </div>
        <div>
          <p className="text-muted-foreground text-xs">Created</p>
          <p className="font-medium">{formatDateMMDDYYYY(order.createdAt)}</p>
        </div>
        {order.externalId && (
          <div>
            <p className="text-muted-foreground text-xs">External ID</p>
            <p className="font-mono text-xs">{order.externalId}</p>
          </div>
        )}
        {order.convertedInvoiceId && (
          <div>
            <p className="text-muted-foreground text-xs">Converted</p>
            <p className="font-medium text-green-600">Invoice created</p>
          </div>
        )}
      </div>

      {order.notes && (
        <div>
          <p className="text-muted-foreground text-xs mb-1">Notes</p>
          <p className="bg-muted rounded p-2 text-xs">{order.notes}</p>
        </div>
      )}

      {/* Line Items */}
      {order.lineItems && order.lineItems.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-muted-foreground mb-2">LINE ITEMS</p>
          <div className="border rounded-md overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-muted/40">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">Description</th>
                  <th className="text-left px-3 py-2 font-medium">Code</th>
                  <th className="text-right px-3 py-2 font-medium">Qty</th>
                  <th className="text-right px-3 py-2 font-medium">Unit Price</th>
                  <th className="text-right px-3 py-2 font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {order.lineItems.map((li, i) => {
                  const prod = li.productId ? products.find((p) => p.id === li.productId) : null;
                  const sd = prod?.schemeDescription?.trim() || null;
                  return (
                    <Fragment key={i}>
                      <tr className="border-t">
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-1.5">
                            {li.description}
                            {li.isFreeFromScheme && (
                              <Badge variant="secondary" className="text-[10px] bg-green-100 text-green-800">
                                FREE
                              </Badge>
                            )}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-muted-foreground">{li.productCode || "—"}</td>
                        <td className="px-3 py-2 text-right">{li.quantity}</td>
                        <td className="px-3 py-2 text-right">${parseFloat(li.unitPrice || "0").toFixed(2)}</td>
                        <td className="px-3 py-2 text-right font-medium">${parseFloat(li.lineTotal || "0").toFixed(2)}</td>
                      </tr>
                      {sd && !li.isFreeFromScheme && (
                        <tr>
                          <td colSpan={5} className="px-3 py-1 text-xs italic text-muted-foreground">
                            {sd}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Totals */}
      <div className="flex flex-col items-end gap-1 text-xs">
        <div className="flex gap-8">
          <span className="text-muted-foreground">Subtotal</span>
          <span>${parseFloat(order.subtotal || "0").toFixed(2)}</span>
        </div>
        {parseFloat(order.freight || "0") > 0 && (
          <div className="flex gap-8">
            <span className="text-muted-foreground">Freight</span>
            <span>${parseFloat(order.freight).toFixed(2)}</span>
          </div>
        )}
        {parseFloat(order.discount || "0") > 0 && (
          <div className="flex gap-8">
            <span className="text-muted-foreground">Discount</span>
            <span>−${parseFloat(order.discount).toFixed(2)}</span>
          </div>
        )}
        <div className="flex gap-8 font-bold text-sm border-t pt-1 mt-1">
          <span>Total</span>
          <span>${parseFloat(order.total || "0").toFixed(2)}</span>
        </div>
      </div>
    </div>
  );
}
