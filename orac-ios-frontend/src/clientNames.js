// A client's name for the screen. Some roles see only their own clients, so a record can point at a
// client that is not in the list. Say so instead of showing the internal record code.
export function clientLabel(clients, clientId) {
  if (!clientId) return "\u2014";
  return clients.find((client) => client.id === clientId)?.name || "Client not in your list";
}

// Words a client will read. With no known name, the email stays polite and never shows a code.
export function quotationEmailHeading(quote, client) {
  const number = quote.quote_number || quote.id;
  const name = String(client?.name || quote.client_name || "").trim();
  return {
    subject: `ORAC Quotation ${number}${name ? ` \u2014 ${name}` : ""}`,
    greeting: `Dear ${name || "client"},`
  };
}
