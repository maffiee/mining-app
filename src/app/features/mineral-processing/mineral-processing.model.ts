export type MineralGrade = 'low' | 'medium' | 'high';

export interface MineralOutput {
  mineralId: string;
  mineralName: string;
  grade: MineralGrade;
  quantity: number;
  unit?: string;
}

export interface MineralProcessing {
  id: string;
  intakeId: string;
  customerId: string;
  customerName: string;
  locationId: string;
  locationName: string;
  sourceLocation: string;
  sourceLocationName: string;
  inputQuantity: number;
  inputUnit: string;
  outputs: MineralOutput[];
  totalOutputQuantity: number;
  wastage: number;
  recoveryRate: number;
  date: string;
  notes?: string;
  status: 'processing' | 'completed';
  createdAt?: any;
  createdBy?: string;
}
