// MCP tool catalog for the Operations Hub. Every tool delegates to the domain service,
// so agent changes follow the same validate -> persist -> broadcast path as page actions.

const DATE = 'YYYY-MM-DD';
const DATE_TIME = "local 'YYYY-MM-DDTHH:mm'";

const ITEMS_SCHEMA = {
  type: 'array',
  description: 'Line items. Each item: description, quantity (default 1) and unitPrice in rand.',
  items: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'What is being quoted or billed.' },
      quantity: { type: 'number', description: 'Quantity (default 1).' },
      unitPrice: { type: 'number', description: 'Price per unit in rand.' },
    },
    required: ['description', 'unitPrice'],
    additionalProperties: false,
  },
};

const LIMIT = { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum records to return.' };

export function createTools(domain) {
  const actor = 'assistant';

  const tools = [
    {
      name: 'get_overview',
      description:
        "Read the live business snapshot: today's date, KPIs, cash flow for the last 6 months, today's and upcoming bookings, follow-ups due, items needing attention and recent activity. Call this first for any question about how the business is doing, or when you need today's date to interpret 'today', 'tomorrow' or 'this week'.",
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: () => domain.overview(),
    },
    {
      name: 'search_records',
      description:
        'Search all records (customers, inbox messages, bookings, quotes, invoices, ledger entries, inventory, follow-ups) for a word or phrase. Returns matching records with type, ID, title and a short snippet. Use it to find a record when you do not know its ID.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Word or phrase to search for.' },
          types: {
            type: 'array',
            items: { type: 'string', enum: ['customer', 'message', 'booking', 'quote', 'invoice', 'ledger', 'inventory', 'followup'] },
            description: 'Optional list of record types to search.',
          },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results (default 20).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      run: (args) => domain.search(args),
    },
    {
      name: 'list_customers',
      description: 'List customers sorted by name. Optional query matches name, company, email, phone or notes.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Search text (optional).' } },
        additionalProperties: false,
      },
      run: (args) => domain.listCustomers(args),
    },
    {
      name: 'list_messages',
      description:
        'List inbox records (emails, WhatsApp, SMS and calls), newest first. filter: all (default), needs_reply, replied or archived. Optional: channel (email, whatsapp, call, sms), contact (search text), limit (default 25). Returns counts.needsReply across the whole inbox.',
      inputSchema: {
        type: 'object',
        properties: {
          filter: { type: 'string', enum: ['all', 'needs_reply', 'replied', 'archived'], description: 'Which messages to list.' },
          channel: { type: 'string', enum: ['email', 'whatsapp', 'call', 'sms'], description: 'Only this channel.' },
          contact: { type: 'string', description: 'Search contact, subject or text.' },
          limit: LIMIT,
        },
        additionalProperties: false,
      },
      run: (args) => domain.listMessages(args),
    },
    {
      name: 'list_bookings',
      description:
        'List calendar bookings by start time. Optional filters: from and to (' + DATE + '), status (scheduled, confirmed, completed, cancelled), upcomingOnly (not yet ended and not cancelled), customerName (matches customer or title), limit.',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Earliest date, ' + DATE + '.' },
          to: { type: 'string', description: 'Latest date, ' + DATE + '.' },
          status: { type: 'string', enum: ['scheduled', 'confirmed', 'completed', 'cancelled'] },
          upcomingOnly: { type: 'boolean', description: 'Only bookings that have not ended and are not cancelled.' },
          customerName: { type: 'string', description: 'Filter by customer or title text.' },
          limit: LIMIT,
        },
        additionalProperties: false,
      },
      run: (args) => domain.listBookings(args),
    },
    {
      name: 'list_quotes',
      description: 'List quotations, newest first. Optional status: draft, sent, accepted, declined or expired; customerName search; limit.',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['draft', 'sent', 'accepted', 'declined', 'expired'] },
          customerName: { type: 'string', description: 'Filter by customer or title text.' },
          limit: LIMIT,
        },
        additionalProperties: false,
      },
      run: (args) => domain.listQuotes(args),
    },
    {
      name: 'list_invoices',
      description:
        'List invoices, newest first. Optional status: draft, sent, unpaid (sent and not paid), overdue (sent, unpaid and past dueAt) or paid; customerName search; limit. Returns totals for unpaid and overdue invoices.',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['draft', 'sent', 'unpaid', 'overdue', 'paid'] },
          customerName: { type: 'string', description: 'Filter by customer or title text.' },
          limit: LIMIT,
        },
        additionalProperties: false,
      },
      run: (args) => domain.listInvoices(args),
    },
    {
      name: 'list_ledger',
      description:
        'List bookkeeping entries (income and expenses), newest first. Optional filters: from and to (' + DATE + '), type (income or expense), limit (default 50). Returns income, expense and net totals for the filtered range.',
      inputSchema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Earliest date, ' + DATE + '.' },
          to: { type: 'string', description: 'Latest date, ' + DATE + '.' },
          type: { type: 'string', enum: ['income', 'expense'] },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum entries (default 50).' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.listLedger(args),
    },
    {
      name: 'list_inventory',
      description: 'List stock items sorted by name, with quantity, unit, reorderLevel and a lowStock flag. Optional: lowStockOnly (only items at or below reorder level), query (name, SKU or category).',
      inputSchema: {
        type: 'object',
        properties: {
          lowStockOnly: { type: 'boolean', description: 'Only items at or below their reorder level.' },
          query: { type: 'string', description: 'Search name, SKU or category.' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.listInventory(args),
    },
    {
      name: 'list_followups',
      description: 'List follow-ups. filter: open (default, not done), due (open and due today or overdue), overdue, done or all. Optional customerName search and limit.',
      inputSchema: {
        type: 'object',
        properties: {
          filter: { type: 'string', enum: ['open', 'due', 'overdue', 'done', 'all'] },
          customerName: { type: 'string', description: 'Filter by customer or title text.' },
          limit: LIMIT,
        },
        additionalProperties: false,
      },
      run: (args) => domain.listFollowups(args),
    },
    {
      name: 'save_customer',
      description: 'Create a customer (omit id; name is required) or update an existing customer (pass id and only the fields to change). Email must look like name@domain.com.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing customer ID (CUS-####) to update.' },
          name: { type: 'string', description: 'Customer name.' },
          company: { type: 'string' },
          email: { type: 'string' },
          phone: { type: 'string' },
          notes: { type: 'string' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.saveCustomer(actor, args),
    },
    {
      name: 'log_message',
      description:
        "Log an email, WhatsApp message, SMS or phone call in the Inbox so it shows on the dashboard. channel: email | whatsapp | call | sms. direction: inbound (from the contact to the business) or outbound. contact: the person's name, number or address. body: the message text or call notes. Inbound messages need a reply by default; pass needsReply:false if no reply is needed. For calls also pass durationMinutes and put the outcome in body. occurredAt is optional (" + DATE_TIME + ", defaults to now).",
      inputSchema: {
        type: 'object',
        properties: {
          channel: { type: 'string', enum: ['email', 'whatsapp', 'call', 'sms'] },
          direction: { type: 'string', enum: ['inbound', 'outbound'] },
          contact: { type: 'string', description: 'Person name, phone number or email address.' },
          customerName: { type: 'string', description: 'Optional customer name to link when it differs from contact.' },
          subject: { type: 'string' },
          body: { type: 'string', description: 'Message text or call notes.' },
          needsReply: { type: 'boolean', description: 'Inbound only: whether a reply is still needed (default true).' },
          durationMinutes: { type: 'number', description: 'Call duration in minutes.' },
          occurredAt: { type: 'string', description: 'When it happened (' + DATE_TIME + ' or ISO). Defaults to now.' },
        },
        required: ['channel', 'direction', 'contact', 'body'],
        additionalProperties: false,
      },
      run: (args) => domain.logMessage(actor, args),
    },
    {
      name: 'update_message',
      description:
        "Update an inbox message. action 'reply' marks an inbound message as replied and stores what was sent in replyText; 'archive' moves it out of the way; 'reopen' puts it back to needing a reply. This only records the reply in the dashboard — it does not send a real email or message.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Message ID (MSG-####).' },
          action: { type: 'string', enum: ['reply', 'archive', 'reopen'] },
          replyText: { type: 'string', description: 'For action reply: the reply that was or will be sent.' },
        },
        required: ['id', 'action'],
        additionalProperties: false,
      },
      run: (args) => domain.updateMessage(actor, args),
    },
    {
      name: 'save_booking',
      description:
        "Create a booking in the calendar (omit id; title and startsAt are required) or update one (pass id and only the fields to change). Times are " + DATE_TIME + " (for example '2026-12-18T10:00'); a date-only startsAt means 09:00. endsAt defaults to one hour after startsAt. status: scheduled (default), confirmed, completed, cancelled.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing booking ID (BKG-####) to update.' },
          title: { type: 'string' },
          startsAt: { type: 'string', description: 'Start (' + DATE_TIME + ').' },
          endsAt: { type: 'string', description: 'End (' + DATE_TIME + '). Defaults to one hour after startsAt.' },
          customerName: { type: 'string' },
          location: { type: 'string' },
          notes: { type: 'string' },
          status: { type: 'string', enum: ['scheduled', 'confirmed', 'completed', 'cancelled'] },
        },
        additionalProperties: false,
      },
      run: (args) => domain.saveBooking(actor, args),
    },
    {
      name: 'set_booking_status',
      description: "Change a booking's status: scheduled, confirmed, completed or cancelled.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Booking ID (BKG-####).' },
          status: { type: 'string', enum: ['scheduled', 'confirmed', 'completed', 'cancelled'] },
        },
        required: ['id', 'status'],
        additionalProperties: false,
      },
      run: (args) => domain.setBookingStatus(actor, args),
    },
    {
      name: 'save_quote',
      description:
        "Create a quotation (omit id; customerName and items are required) or update one (pass id and only the fields to change; passing items replaces the whole list). Each item: { description, quantity, unitPrice } in rand; line totals and the quote total are calculated. status: draft (default), sent, accepted, declined. validUntil is a YYYY-MM-DD date. The quote number (QT-####) is the record id.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing quote ID (QT-####) to update.' },
          customerName: { type: 'string' },
          title: { type: 'string' },
          items: ITEMS_SCHEMA,
          status: { type: 'string', enum: ['draft', 'sent', 'accepted', 'declined'] },
          validUntil: { type: 'string', description: 'Date the quote expires, ' + DATE + '.' },
          notes: { type: 'string' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.saveQuote(actor, args),
    },
    {
      name: 'set_quote_status',
      description: "Change a quotation's status: draft, sent, accepted or declined. After a quote is accepted, create the invoice with save_invoice({ quoteId }).",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Quote ID (QT-####).' },
          status: { type: 'string', enum: ['draft', 'sent', 'accepted', 'declined'] },
        },
        required: ['id', 'status'],
        additionalProperties: false,
      },
      run: (args) => domain.setQuoteStatus(actor, args),
    },
    {
      name: 'save_invoice',
      description:
        'Create an invoice (omit id). Either pass quoteId to copy the customer, title and items from a quotation, or pass customerName and items [{ description, quantity, unitPrice }]. issuedAt defaults to today, dueAt defaults to 14 days after issuedAt (' + DATE + '). New invoices start as draft — use set_invoice_status to mark them sent or paid. Pass id to update an existing unpaid invoice. The invoice number (INV-####) is the record id.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing invoice ID (INV-####) to update.' },
          quoteId: { type: 'string', description: 'Quote ID to copy customer, title and items from.' },
          customerName: { type: 'string' },
          title: { type: 'string' },
          items: ITEMS_SCHEMA,
          issuedAt: { type: 'string', description: 'Issue date, ' + DATE + '.' },
          dueAt: { type: 'string', description: 'Due date, ' + DATE + '.' },
          notes: { type: 'string' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.saveInvoice(actor, args),
    },
    {
      name: 'set_invoice_status',
      description:
        "Change an invoice status: 'sent' when it is issued to the customer, 'paid' when the money is received (this also records a Sales income entry in bookkeeping dated today), or 'draft'/'sent' to reopen a paid invoice (which removes that automatic income entry).",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Invoice ID (INV-####).' },
          status: { type: 'string', enum: ['draft', 'sent', 'paid'] },
        },
        required: ['id', 'status'],
        additionalProperties: false,
      },
      run: (args) => domain.setInvoiceStatus(actor, args),
    },
    {
      name: 'record_ledger_entry',
      description:
        "Record money in (income) or out (expense) in bookkeeping: pass type ('income' or 'expense'), description, amount (positive rand amount, for example 450 or 1250.50), and optionally category, date (YYYY-MM-DD, default today) and reference. Pass id to correct an existing entry.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing ledger entry ID (LED-####) to update.' },
          type: { type: 'string', enum: ['income', 'expense'] },
          category: { type: 'string', description: 'Category such as Sales, Fuel, Rent, Materials, Transport, Utilities, Marketing, Wages.' },
          description: { type: 'string' },
          amount: { type: 'number', description: 'Positive rand amount.' },
          date: { type: 'string', description: 'Entry date, ' + DATE + ' (default today).' },
          reference: { type: 'string' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.recordLedgerEntry(actor, args),
    },
    {
      name: 'save_inventory_item',
      description:
        "Create a stock item (omit id; name required; quantity defaults to 0, unit defaults to 'units', reorderLevel defaults to 0) or update one (pass id and only the fields to change). quantity is the absolute stock on hand. The item is flagged low stock when quantity is at or below reorderLevel. Use adjust_stock for adding or removing stock.",
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing item ID (ITM-####) to update.' },
          name: { type: 'string' },
          sku: { type: 'string' },
          category: { type: 'string' },
          quantity: { type: 'number', description: 'Stock on hand (absolute).' },
          unit: { type: 'string', description: 'Unit of measure, e.g. pcs, kg, litres.' },
          reorderLevel: { type: 'number', description: 'Flag as low stock at or below this quantity.' },
          costPrice: { type: 'number' },
          sellPrice: { type: 'number' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.saveInventoryItem(actor, args),
    },
    {
      name: 'adjust_stock',
      description:
        'Increase or decrease stock on hand. Identify the item by id or by its exact name, and pass change: a positive number for stock received or a negative number for stock used or sold (for example 12 or -3). Stock cannot go below zero. Optional reason is recorded in the activity log.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Item ID (ITM-####).' },
          name: { type: 'string', description: 'Exact item name, when id is not known.' },
          change: { type: 'number', description: 'Signed quantity change: positive adds stock, negative removes it.' },
          reason: { type: 'string', description: 'Why stock changed, e.g. delivery, sale, stock count.' },
        },
        required: ['change'],
        additionalProperties: false,
      },
      run: (args) => domain.adjustStock(actor, args),
    },
    {
      name: 'save_followup',
      description:
        'Create a follow-up task (omit id; title is required) or update one (pass id and only the fields to change). dueDate is YYYY-MM-DD (optional), priority is low, medium or high (default medium). customerName links it to a customer when one with that name exists. Complete it with complete_followup.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing follow-up ID (FUP-####) to update.' },
          title: { type: 'string' },
          customerName: { type: 'string' },
          dueDate: { type: 'string', description: 'Due date, ' + DATE + ', or empty to clear.' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          notes: { type: 'string' },
        },
        additionalProperties: false,
      },
      run: (args) => domain.saveFollowup(actor, args),
    },
    {
      name: 'complete_followup',
      description: 'Mark a follow-up as done (done defaults to true) or reopen it with done:false.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Follow-up ID (FUP-####).' },
          done: { type: 'boolean', description: 'true to complete (default), false to reopen.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      run: (args) => domain.completeFollowup(actor, args),
    },
    {
      name: 'delete_record',
      description:
        "Permanently delete one record. type is one of: customer, message, booking, quote, invoice, ledger, inventory, followup. Only use this when the owner explicitly asks to remove that specific record. Deleting a customer unlinks their history; deleting a paid invoice also removes its automatic bookkeeping entry; deleting a follow-up, stock item, booking, quote, message or ledger entry removes it completely. This cannot be undone.",
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['customer', 'message', 'booking', 'quote', 'invoice', 'ledger', 'inventory', 'followup'], description: 'Which kind of record to delete.' },
          id: { type: 'string', description: 'Record ID, e.g. FUP-1001, INV-1001, CUS-1001.' },
        },
        required: ['type', 'id'],
        additionalProperties: false,
      },
      run: (args) => domain.deleteRecord(actor, args),
    },
  ];

  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  return {
    list: () => tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
    get: (name) => byName.get(name) || null,
    call: async (name, args) => {
      const tool = byName.get(name);
      if (!tool) return null;
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      return tool.run(input);
    },
  };
}
