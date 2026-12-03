// Supabase project for the shared household (FR-11, FR-12).
// The anon key is public by design: the database's row-level security protects the data (NFR-6).
// Leave both empty to run the app device-only (v1.1 behaviour).
self.HEMKASSAN_CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: '',
};
