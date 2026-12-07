export interface MaterialIntake {
  id: string;
  customerId: string;
  customerName: string;
  locationId: string;
  locationName: string;
  quantity: number; // RAW ore in kg - always raw, no mineral type
  unit: string; // kg
  date: string; // intake date YYYY-MM-DD
  notes?: string;
  status: 'pending' | 'processing' | 'completed';
  createdAt?: any;
  createdBy?: string;

  sourceLocation: string; // NEW - where mined, e.g. Lagos
  sourceLocationName: string; // NEW - same, for display
}
