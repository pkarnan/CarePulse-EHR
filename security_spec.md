# CarePulse EHR Firestore Security Specification

## 1. Data Invariants
1. **Master Gate & Chart Isolation**: Every medical record (`/patients/{patientId}/records/{recordId}`), AI diagnosis (`/patients/{patientId}/diagnoses/{diagnosisId}`), and care message (`/patients/{patientId}/messages/{messageId}`) cannot exist without an active parent `/patients/{patientId}` document, and access is strictly derived from the parent chart's `patientUid` or `providerUid` (or verified system admin).
2. **Identity & Anti-Escalation**: Users creating their own `/users/{uid}` profile are strictly restricted to `role: 'patient'` unless verified as an Admin. Users cannot self-assign `provider` or admin privileges.
3. **PII Split Isolation**: Sensitive user contact fields (`email`, `phone`, `dob`, `emergencyContact`) live in `/users/{uid}/private/info`, accessible exclusively to the owner (`uid`) or verified Admin—never readable by other patients or general queries.
4. **Temporal & Immutable Integrity**: All `createdAt` and `updatedAt` timestamps must match `request.time`. Immutable foreign keys (`patientUid`, `patientId`, `authorUid`, `mrn`, `createdAt`) cannot be altered after creation.
5. **Terminal State Locking**: Completed or cancelled appointments, and clinician-signed AI diagnoses, are locked against subsequent client modifications except by an Admin.
6. **Provider Authorship Integrity**: Only verified providers or admins can author `authorRole: 'provider'` records or sign off (`clinicianReviewed: true`) on AI diagnoses.

## 2. The "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)
1. **Self-Assigned Provider Role**: Non-admin creates `/users/{uid}` with `{ "role": "provider" }`.
2. **Shadow Field Injection**: User creates `/patients/{patientId}` with extra undocumented ghost key `{ "isVerified": true }`.
3. **Spoofed Admin Email (Unverified)**: Attacker sends token with admin email where `email_verified == false`.
4. **PII Cross-User Read**: Authenticated user A attempts `get` on `/users/{userB}/private/info`.
5. **Unbounded List Scrape**: Authenticated user runs unfiltered `list` on `/patients` expecting all charts.
6. **Path ID Poisoning**: Attacker writes `/patients/<1500-char-junk-id>` or invalid characters `../admin`.
7. **Orphaned Medical Record**: User creates `/patients/nonexistent_id/records/rec1`.
8. **Patient Impersonating Provider**: Patient writes `/patients/{patientId}/records/rec1` with `authorRole: "provider"`.
9. **Client Timestamp Forgery**: User submits `createdAt` set to a past date instead of `request.time`.
10. **Terminal Appointment Tampering**: Patient tries to mutate an appointment whose `status` is already `"completed"`.
11. **Oversized Array / String Exhaustion**: Payload contains 15 allergies (`> 10`) or 10KB `summary` (`> 2500` chars).
12. **Patient Modifying Clinician Sign-Off**: Patient updates `/patients/{id}/diagnoses/{dxId}` to set `clinicianReviewed: true`.
