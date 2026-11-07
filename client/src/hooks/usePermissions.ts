import { useAuth } from "./useAuth";

export type UserRole = "super_admin" | "admin" | "poster" | "viewer";

export function usePermissions() {
  const { user } = useAuth();
  const role = (user?.role as UserRole) || "viewer";
  const invoiceEditLockHours = user?.invoiceEditLockHours ?? 72;

  return {
    role,
    invoiceEditLockHours,
    // User Management
    canManageUsers: role === "super_admin",
    canViewUsers: true, // All can view
    canEditUsers: role === "super_admin",
    canResetPassword: role === "super_admin",
    
    // Customers
    canManageCustomers: role === "super_admin" || role === "admin",
    canViewCustomers: true,
    
    // Products/Inventory
    canManageProducts: role === "super_admin" || role === "admin",
    canChangePrices: role === "super_admin",
    canViewProducts: true,
    
    // Product Schemes
    canManageSchemes: role === "super_admin" || role === "admin",
    canViewSchemes: true,
    
    // Invoices
    canCreateInvoice: role === "super_admin" || role === "admin",
    canEditInvoice: role === "super_admin" || role === "admin",
    canDeleteInvoice: role === "super_admin" || role === "admin",
    canPostToQuickBooks: role === "super_admin" || role === "admin" || role === "poster",
    canViewInvoices: true,
    canPrintInvoices: true, // All can print
    
    // Dashboard
    canViewDashboard: true,
    canManageDashboard: role === "super_admin" || role === "admin",
    
    // QuickBooks
    canManageQuickBooks: role === "super_admin" || role === "admin",
    
    // Profitability
    canViewProfitInvoice: role === "super_admin",
  };
}
