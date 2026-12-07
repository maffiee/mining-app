export interface SettlementItem {
  mineralId: string;
  mineralName: string;
  grade: 'low' | 'medium' | 'high';
  quantity: number;
  unitPrice: number; // auto from mineral_pricing
  amount: number; // quantity * unitPrice
}

export interface CustomerSettlement {
  id: string;
  processingId: string;
  customerId: string;
  customerName: string;
  locationId: string;
  locationName: string;
  sourceLocation: string;
  sourceLocationName: string;
  items: SettlementItem[];
  totalQuantity: number;
  totalAmount: number;
  amountPaid: number;
  balance: number;
  status: 'pending' | 'partially-paid' | 'paid';
  date: string;
  createdAt?: any;
  createdBy?: string;
}
