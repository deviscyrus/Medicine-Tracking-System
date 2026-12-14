# Data Architecture & Persistence Layer

MedTrack uses one MongoDB database accessed directly through the official Node.js driver. Operational entities are stored as documents in collections; references between records are logical application-level IDs rather than MongoDB-enforced foreign keys.

## Database Configuration

| Service/Module | DB Type | Profile | Driver | Connection | Migration Tool |
|---|---|---|---|---|---|
| MedTrack application | MongoDB | One runtime configuration for local and hosted deployments | MongoDB Node.js driver 6.17.x | Environment overrides the optional local config file; defaults to loopback MongoDB and the `medicine_tracking_system_db` database | None; startup creates missing collections, applies validators, and ensures indexes |

Collection validation is defined in application code for the main domain collections. Startup creates unique indexes for health-centre, medicine, supplier, user email, and stock centre/medicine pairs; it also creates geospatial, lookup, expiry, request-history, audit, and token/session TTL indexes. Security support collections are created by writes or startup upserts and do not have the same JSON Schema validators as the main domain collections.

## Data Ownership per Service

| Service | Tables Owned | ORM Framework | Caching | Notes |
|---|---|---|---|---|
| MedTrack Node.js monolith | `healthcentres`, `medicines`, `suppliers`, `stockrecords`, `expired_stock`, `stock_movements`, `requests`, `patients`, `patient_visits`, `users`, `sessions`, `auth_tokens`, `auth_setup`, `counters`, `record_archive`, `audit_logs` | None; direct MongoDB Node.js driver access | None detected | One application owns all collections; modules are logical code areas, not separate services |

## Entity Model

The diagram shows the core operational and account relationships. References such as `centreId`, `patientId`, and `medicineId` are checked by application logic where needed; MongoDB does not enforce foreign keys. A stock document is unique by its centre and medicine pair.

<!-- mermaid-checked: every attribute is `<type> <name> [<key>] ["<description>"]` with at most one of PK/FK/UK, no \n in descriptions, no {} in descriptions, every relationship label is double-quoted -->
```mermaid
erDiagram
    HealthCentre ||--o{ StockRecord : "holds"
    Medicine ||--o{ StockRecord : "catalogue item for"
    HealthCentre ||--o{ ExpiredStock : "quarantines"
    Medicine ||--o{ ExpiredStock : "expired medicine"
    Supplier }o--o{ Medicine : "supplies by id array"
    HealthCentre ||--o{ Patient : "registers"
    Patient ||--o{ PatientVisit : "has"
    HealthCentre ||--o{ PatientVisit : "hosts"
    User ||--o{ PatientVisit : "authors"
    HealthCentre o|--o{ User : "assigns staff"
    Medicine ||--o{ Request : "requested medicine"
    Supplier o|--o{ Request : "supplier order target"
    HealthCentre o|--o{ Request : "request centre"
    User ||--o{ Session : "owns"
    Medicine ||--o{ StockMovement : "movement medicine"
    HealthCentre o|--o{ StockMovement : "movement centre"
    HealthCentre {
        int id PK
        string name UK
        string district
        string level
        double longitude
        double latitude
    }
    Medicine {
        int id PK
        string name UK
        string category
        string unit
        int minLevel
    }
    Supplier {
        int id PK
        string name UK
        string contact
        array medicineIds
    }
    StockRecord {
        objectId id PK
        int centreId FK
        int medicineId FK
        int quantity
        date expiry
        date recorded
    }
    ExpiredStock {
        objectId id PK
        int centreId FK
        int medicineId FK
        int quantity
        date expiry
        date quarantinedAt
    }
    Patient {
        int id PK
        int healthCentreId FK
        string name
        string gender
        date dateOfBirth
        string phone
        string allergies
    }
    PatientVisit {
        string id PK
        int patientId FK
        int healthCentreId FK
        string doctorId
        string diagnosis
        date at
    }
    User {
        objectId id PK
        int healthCentreId FK
        string email UK
        string role
        boolean active
    }
    Request {
        string id PK
        string requestType
        int medicineId FK
        int supplierId FK
        int centreId FK
        int sourceCentreId FK
        int destinationCentreId FK
        string status
    }
    Session {
        string id PK
        objectId userId FK
        date expiresAt
    }
    StockMovement {
        objectId id PK
        int medicineId FK
        int centreId FK
        string type
        int quantity
        date at
    }
```

### Collection and Relationship Reference

| Collection | Identifier and principal fields | Relationships and constraints |
|---|---|---|
| `healthcentres` | Integer `_id`; name, district, level, GeoJSON point | Name is unique; referenced by stock, users, patients, requests, visits, and movement details |
| `medicines` | Integer `_id`; name, category, unit, minimum level | Name is unique; referenced by supplier medicine arrays, stock, requests, visits, and movements |
| `suppliers` | Integer `_id`; name, contact, `supplies[]` | Name is unique; each supplied medicine ID is checked before writes |
| `stockrecords` | Mongo-generated `_id`; centre ID, medicine ID, quantity, expiry, recorded time | Unique index on centre ID plus medicine ID; aggregation joins the centre and medicine collections |
| `expired_stock` | Original stock `_id`; centre ID, medicine ID, quantity, expiry, quarantine time | Retains a quarantined expired lot independently from the active centre/medicine balance |
| `stock_movements` | Mongo-generated `_id`; type, medicine ID, quantity, timestamp, optional centre and reference details | Append-style activity record for dispense, receive, transfer, adjustment, and expiry quarantine actions |
| `requests` | String `_id`; type, medicine, quantity, status, creator, timestamps, history | Supplier request uses supplier and centre IDs; transfer uses source and destination centre IDs |
| `patients` | Integer `_id`; demographics, contact, allergies, centre ID, creation time | Patient is assigned to one health centre |
| `patient_visits` | UUID string `_id`; patient, centre, doctor, complaint, diagnosis, report, embedded medication | Visit references patient and health centre; doctor ID is stored as a string |
| `users` | Mongo `ObjectId`; email, password hash, role, active, optional centre ID | Email is unique; role and centre are used for application authorization |
| `sessions` | Hashed token `_id`; user ID, expiry | One user can have multiple expiring sessions |
| `auth_tokens` | Hashed token `_id`; purpose, expiry, email and/or user ID | Used for invitations, password resets, and email changes; TTL index removes expired entries |
| `auth_setup` | Singleton bootstrap marker | Tracks whether initial account setup is complete |
| `counters` | Collection name `_id`; current sequence | Generates integer IDs for health centres, medicines, suppliers, and patients |
| `record_archive` | UUID `_id`; resource, original record ID, embedded document, archive and restore metadata | Generic archive snapshot; intentionally has no fixed foreign-key relation |
| `audit_logs` | Mongo-generated `_id`; actor, action, resource, record ID, timestamp, details | Append-style audit history; actor and record IDs are stored as references |

## Key Repository Methods

There are no repository interfaces or ORM repositories. Application logic reads and writes MongoDB collections directly through the driver.

| Service/Module | Repository or data-access function | Notable methods | Purpose |
|---|---|---|---|
| Dashboard and inventory | `dashboardData`, `stockPipeline` | `find`, `aggregate`, `$lookup`, `$unwind` | Loads catalogue, centre-scoped stock, recent movements, and dashboard summaries |
| Inventory operations | Stock operation functions | `findOne`, `updateOne`, `insertOne`, `bulk` transaction writes | Maintains quantities and records deliveries, dispensing, and transfers |
| Reports | Nearest-stock report query | `$geoNear`, `$lookup`, `$match`, `$project` | Finds nearby centres with available stock using the health-centre geospatial index |
| Patient care | Patient and visit functions | `find`, `insertOne`, stock update, movement insert | Loads patient history and saves visits alongside medicine dispensing |
| Archive and audit | Archive helpers | `findOne`, `insertOne`, `updateOne`, `deleteOne` | Saves snapshots, checks restore conflicts, restores required parents, and records audit events |
| Account and session | Authentication functions | `findOne`, `insertOne`, `updateOne`, `deleteMany` | Handles credentials, session state, single-use tokens, and account lifecycle |

## Caching Strategy

No server-side or distributed cache provider is configured. The browser keeps the current dashboard and page data in in-memory application state; data is reloaded through the API. MongoDB indexes and aggregation pipelines are used for query efficiency, not as application caches.

## Data Ownership Boundaries

All collections reside in one MongoDB database and are owned by the same Node.js application. Functional boundaries such as inventory, patient care, accounts, requests, and archive are logical modules within the monolith. There is no cross-service database access, message broker, CQRS read store, or separate database per module. Dashboard and report queries may join collections through MongoDB aggregation.

### Data Classification & Sensitivity

| Entity | Sensitive Fields | Classification | Controls in Place |
|---|---|---|---|
| `users` | Name, email, password hash | PII and authentication data | Passwords use scrypt hashes; role and centre checks restrict access; no app-level field encryption or masking is defined |
| `patients` | Name, date of birth, phone, address, allergies | PII and PHI | Centre-scoped application access; no app-level field encryption or masking is defined |
| `patient_visits` | Complaint, diagnosis, report, medication, doctor identity | PHI and PII | Doctor role and patient-centre checks; no app-level field encryption or masking is defined |
| `auth_tokens` and `sessions` | Hashed token identifiers, account email or user reference | Authentication data and potentially PII | Tokens are stored as hashes; expiration indexes and single-use checks are used |
| `record_archive` | Embedded snapshots of deleted records | Inherits PII or PHI from the archived resource | System-administrator-only UI/API access; no app-level field encryption or masking is defined |
| `audit_logs` | Actor name and identifiers, resource and record references | PII-adjacent audit data | System-administrator-only access in the application |

No payment-card data was identified in the collection models. Database-level encryption, backup protection, and operational access controls are deployment responsibilities and are not configured by the application code.
