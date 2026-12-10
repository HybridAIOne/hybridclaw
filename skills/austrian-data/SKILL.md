---
name: austrian-data
description: Austrian public data. Vienna markets, tree collection, Fiaker, trees, dog areas, toilets and fountains. AGES bathing water and Austrian Parliament records.
metadata:
  hybridclaw:
    tags: ["region:AT"]
    category: research
---

Use the HybridAI connector. Describe only the selected tool through `tool_catalog`, then run it by exact name with `action=call`.

| Question | Tool | Evidence to return |
| --- | --- | --- |
| Where in Vienna? | `hybridai__vienna_places` | Select one layer. Use a map box or a supported district. Cite Stadt Wien and the returned source. Market points identify whole markets. Report the listed operating dates and flag conflicting hours. Tree collection can have future opening dates. A list is a sample when more records match. Preserve tree measurement ranges, unknowns and the listed WC category. |
| What did AGES measure at a bathing site? | `hybridai__at_bathing_water` | Match the designated site and municipality. Quote the sample date, units and any laboratory qualifier. Summer samples describe conditions at sampling time. |
| Which parliamentary items match a subject? | `hybridai__at_parliament_search` | Search Nationalrat records by legislative period and indexed German keyword. Cite the returned item links and dates. |
| What does a known item, sitting or member record say? | `hybridai__at_parliament_detail` | Use its official detail path. Cite the Parliament page and distinguish the item's date from the record update. |
