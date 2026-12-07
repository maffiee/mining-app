export interface Customer {
  id: string;
  name: string;
  phone: string;
  whatsapp?: string;
  email?: string;
  address?: string;
  location?: string;
  notes?: string;
  status?: 'active' | 'inactive' | 'blocked';
  // CRM totals - auto-calculated, don't edit in form
  totalBoughtKg?: number;
  totalBoughtAmount?: number;
  totalPaid?: number;
  balance?: number;
  lastTransactionAt?: string;
  createdAt: unknown;
}
