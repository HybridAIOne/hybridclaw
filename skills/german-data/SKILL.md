---
name: german-data
description: Find dm.de products and store stock, compare billiger.de prices, or check Deutsche Bahn station boards.
metadata:
  hybridclaw:
    category: research
    tags: ["region:DE"]
---

Use the linked account’s tool catalog. Describe the one tool needed and follow its returned schema.

- For dm.de products, use `hybridai__dm__searchProducts`. For stock at a particular German store, resolve the product and store before checking availability.
- For billiger.de prices, find a product ID with the available search or `hybridai__billiger__billiger_suggest`. Use `hybridai__billiger__billiger_product_offers` for retailers and prices including shipping. Link the offer and report its displayed price.
- When the rail connector is available, resolve the DB station with `hybridai__rail__search_stations`, then use `hybridai__rail__get_departures` with that station ID and provider `db`. Include the data timestamp, preserve unknown delays and credit Deutsche Bahn. For journey planning use the Bahn skill.
