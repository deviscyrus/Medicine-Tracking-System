# Architecture Diagram

MedTrack is a browser-based medicine and patient-record application served by one Node.js process. The application stores operational and account data in MongoDB and uses email drafts or optional SMTP for account and supplier communications.

## Application Architecture

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    subgraph Client["Client Layer"]
        Browser["Browser UI"]
    end
    subgraph App["Application Layer"]
        Http["Node.js HTTP server"]
        Ui["Embedded HTML CSS and JavaScript"]
        Routes["JSON API and access checks"]
        Logic["Validation and business operations"]
        Auth["Authentication utilities"]
    end
    subgraph Data["Data Layer"]
        Driver["MongoDB Node driver"]
        Db[("MongoDB database")]
    end
    subgraph External["Optional Communication"]
        MailApp["Default email application"]
        Smtp["SMTP relay"]
    end

    Browser -->|"same-origin requests"| Http
    Http -->|"serves application"| Ui
    Browser -->|"JSON requests"| Routes
    Routes -->|"validate and authorize"| Logic
    Routes -->|"login and token operations"| Auth
    Logic -->|"collection operations"| Driver
    Driver -->|"queries and writes"| Db
    Logic -->|"email draft link"| MailApp
    Logic -->|"configured reset email"| Smtp
```

### Technology Stack Summary

| Layer | Technology | Version | Purpose |
|---|---|---:|---|
| Runtime | Node.js | 16.20.1 or later | Hosts the HTTP server and application logic |
| Web UI | HTML, CSS, browser JavaScript | Browser-provided | Single-page interface embedded in the server source |
| HTTP | Node.js built-in `http` | Runtime-provided | Serves the UI and same-origin JSON API |
| Database | MongoDB | Server version is deployment-defined | Stores users, inventory, requests, patients, movements, archive, and audit data |
| Database access | `mongodb` Node.js driver | 6.17.x | Direct collection operations, aggregation, validation, and transactions where available |
| Email | `emailjs` | 4.x | Optional SMTP delivery for administrator password reset |
| Password security | Node.js `crypto.scrypt` | Runtime-provided | Password hashing and verification |

### Data Storage & External Services

MongoDB is the only persistent application datastore. Collection validators and indexes are prepared at startup; there is no ORM, SQL database, message broker, Redis cache, or separate repository service. Email communication is either a `mailto:` draft opened by the user's email application or SMTP delivery for configured administrator reset emails. SMTP is optional.

### Key Architectural Decisions

- The application is a small monolith: the HTTP routes, business operations, database access, and embedded browser application are maintained in one main JavaScript file, with password and token primitives in `auth.js`.
- The server uses MongoDB collection validators, indexes, direct collection access, and aggregation pipelines rather than an ORM.
- Multi-document operations use MongoDB transactions when the server is a replica set or mongos; standalone MongoDB runs without transaction support.

## Component Relationships

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart LR
    subgraph Presentation["Presentation"]
        cBrowser["Browser interface"]
        cShell["Embedded application shell"]
    end
    subgraph Application["Application"]
        cServer["HTTP server"]
        cApi["API routing and authorization"]
        cDomain["Business operations"]
        cAuth["Authentication utilities"]
    end
    subgraph Persistence["Persistence"]
        cMongoDriver["MongoDB driver"]
        cMongoDb[("MongoDB collections")]
    end
    subgraph Messaging["Messaging"]
        cMailto["Email application draft"]
        cSmtp["Optional SMTP mailer"]
    end

    cBrowser -->|"loads"| cServer
    cServer -->|"returns"| cShell
    cBrowser -->|"submits JSON"| cApi
    cApi -->|"delegates"| cDomain
    cApi -->|"authenticates"| cAuth
    cDomain -->|"reads and writes"| cMongoDriver
    cAuth -->|"reads and writes"| cMongoDriver
    cMongoDriver -->|"queries"| cMongoDb
    cDomain -->|"creates draft link"| cMailto
    cAuth -->|"sends when configured"| cSmtp
```

### Component Inventory

| Component | Layer | Type | Responsibility |
|---|---|---|---|
| Browser interface | Presentation | Vanilla browser UI | Sign-in, navigation, inventory, patient, request, report, and administration screens |
| Embedded application shell | Presentation | HTML/CSS/JavaScript | Renders the client application and handles same-origin API calls |
| HTTP server | Application | Node.js built-in server | Serves the application and dispatches `/api` requests |
| API routing and authorization | Application | Route functions | Validates request methods, identities, roles, and centre scope |
| Business operations | Application | Domain functions | Performs inventory, patient, request, reporting, archive, and audit operations |
| Authentication utilities | Application | `auth.js` module | Normalizes email, hashes passwords, issues random tokens, and verifies credentials |
| MongoDB driver | Persistence | Official Node.js driver | Implements collection reads, writes, aggregation, and optional transactions |
| MongoDB collections | Persistence | Document database | Persists operational, security, and audit records |
| Email application draft | Messaging | `mailto:` integration | Lets users review and send invitations, confirmations, and supplier order messages |
| Optional SMTP mailer | Messaging | SMTP integration | Delivers system-administrator password reset messages when configured |
