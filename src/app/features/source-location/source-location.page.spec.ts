import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SourceLocationPage } from './source-location.page';

describe('SourceLocationPage', () => {
  let component: SourceLocationPage;
  let fixture: ComponentFixture<SourceLocationPage>;

  beforeEach(() => {
    fixture = TestBed.createComponent(SourceLocationPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
