let unsaved = false;

export function setLeaveGuard(active: boolean): void {
  unsaved = active;
}

export function hasUnsavedLeaveGuard(): boolean {
  return unsaved;
}

export const LEAVE_WARNING = "You have unsaved changes that may not be recoverable. Leave this page anyway?";
