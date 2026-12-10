---
name: european-data
description: Find EU public tenders (TED), company LEIs and parents (GLEIF), European open datasets, and electricity generation by source.
metadata:
  hybridclaw:
    tags: ["region:EU"]
    category: research
---

Choose the lookup that answers the question. Use `tool_catalog` to describe that exact tool when its parameters are needed, then call it.

| Question | Tool | Evidence to return |
| --- | --- | --- |
| Which public tenders match a topic, country or closing period? | `hybridai__ted_search` | Link the TED notices. Keep publication dates separate from submission deadlines, which can vary by lot. |
| Which legal entity or accounting parent is on record? | `hybridai__gleif_lookup` | Match legal name, jurisdiction and LEI. Follow a returned parent LEI when its name is needed. Distinguish direct and ultimate parents and preserve any reporting exception. |
| Where can I find a dataset on this topic? | `hybridai__eu_dataset_search` | Cite the catalog record and publisher. Include a distribution link when available. Read the underlying data before reporting statistics. |
| How much electricity came from each generation source? | `hybridai__electricity_generation` | Report the country, interval, units and Energy-Charts attribution. This measures public net generation. |
