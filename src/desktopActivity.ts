// Dialogs and their reads/writes must finish before the updater can restart.
let active = 0;

export function desktopActivityPending() {
  return active > 0;
}

export async function trackDesktopActivity<T>(activity: () => Promise<T>) {
  active++;
  try {
    return await activity();
  } finally {
    active--;
  }
}
