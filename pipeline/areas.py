"""Study areas: low-lying Marin County shoreline neighborhoods with a NOAA tide gauge nearby.

bbox is (west, south, east, north) in degrees. Roads that leave the bbox count as ways out to the
rest of the region, so each bbox is drawn wide enough to include the routes residents actually use.

Why only San Francisco Bay for now: Southern California harbor towns (Balboa Island, Naples,
Mission Bay) are held back by thin seawalls and bulkheads that bare-earth lidar removes as
"not ground". Without wall heights the model would flood them on ordinary tides, so they are left
out until wall crest data is added, rather than published with numbers we can't stand behind.

events: real flood days with what was publicly reported. `roads` are street names reported under
water or closed; `expect_dry` marks a day officials reported no significant flooding. The build
looks up the observed peak at the area's gauge, and scripts/stats.mjs scores the model on each.
"""

ABC7_JAN = "https://abc7news.com/post/been-insane-king-tides-storms-bring-4th-day-flooding-marin-county/18358192/"
SFIST_NOV23 = "https://sfist.com/2026/11/23/roads-in-marin-already-closed-from-flooding-due-to-king-tides/"
LNM_NOV23 = "https://localnewsmatters.org/2026/11/23/marin-county-flooding-prompts-road-closures-in-corte-madera-larkspur-and-mill-valley/"

AREAS = [
    {
        "id": "marin",
        "name": "Richardson Bay shore",
        "region": "Mill Valley, Strawberry & Sausalito",
        "bbox": (-122.545, 37.865, -122.485, 37.905),
        "station": "9414290",
        "station_name": "San Francisco",
        "events": [
            {"date": "2026-01-03", "label": "Jan 3, 2026: king tide + storm",
             "report": "US-101 connector at Manzanita (Shoreline Highway) closed for much of the day.",
             "roads": ["Shoreline Highway"], "sources": ["https://abc7news.com/18353294/"]},
            {"date": "2026-01-06", "label": "Jan 6, 2026: king tide + atmospheric river",
             "report": "Tidal flooding on US-101 in Marin during heavy rain.",
             "roads": ["Shoreline Highway"], "rain": True, "sources": ["https://opc.ca.gov/?p=29220"]},
            {"date": "2026-11-19", "label": "Nov 19, 2026",
             "report": "Caltrans: tidal flooding at US-101 / SR-1 (Manzanita).",
             "roads": ["Shoreline Highway"],
             "sources": ["https://dot.ca.gov/caltrans-near-me/district-4/d4-news/2026-11-19-us101-sr1-flooding-marin"]},
            {"date": "2026-11-23", "label": "Nov 23, 2026",
             "report": "Mill Valley police: Miller Avenue closed both ways between Camino Alto and Almonte; Redwood Highway Frontage Road closed at Hamilton Drive.",
             "roads": ["Miller Avenue", "Redwood Highway Frontage Road"], "sources": [SFIST_NOV23, LNM_NOV23]},
        ],
    },
    {
        "id": "larkspur",
        "name": "Larkspur & Corte Madera",
        "region": "Corte Madera Creek",
        "bbox": (-122.545, 37.915, -122.495, 37.955),
        "station": "9414290",
        "station_name": "San Francisco",
        "events": [
            {"date": "2026-01-05", "label": "Jan 5, 2026: 4th day of flooding",
             "report": "Lucky Drive, Fifer Avenue and Doherty Drive at Redwood High School flooded and closed.",
             "roads": ["Lucky Drive", "Fifer Avenue", "Doherty Drive"], "sources": [ABC7_JAN]},
            {"date": "2026-11-23", "label": "Nov 23, 2026",
             "report": "Lucky Drive closed between Doherty and Fifer; Golden Hind Passage closed near Cove School; Creekside Drive closed at Larkspur Plaza Drive; Riviera Drive / Via La Brisa area closed.",
             "roads": ["Lucky Drive", "Golden Hind Passage", "Creekside Drive", "Riviera Drive", "Via La Brisa"], "sources": [SFIST_NOV23, LNM_NOV23]},
        ],
    },
]

# Tested but not published: the model did not match what happened, for the reasons given.
HELD_BACK = [
    {
        "id": "sf",
        "why": "Missed the Embarcadero flooding of Jan 3, 2026: the road sits on the seawall and likely flooded by waves and drains, which a still-water model cannot see.",
        "name": "Embarcadero & Mission Bay",
        "region": "San Francisco",
        "bbox": (-122.408, 37.762, -122.382, 37.808),
        "station": "9414290",
        "station_name": "San Francisco",
        "events": [
            {"date": "2026-01-03", "label": "Jan 3, 2026: king tide + storm",
             "report": "Embarcadero lanes flooded.", "roads": ["The Embarcadero"],
             "sources": ["https://www.ktvu.com/news/rain-king-tides-continue-flood-bay-area-communities"]},
        ],
    },
    {
        "id": "alameda",
        "why": "False alarm on Nov 24, 2026: Bay Farm Island is built around lagoons held at a set level by tide gates and pumps, which the model treats as open bay. Needs tide-gate locations.",
        "name": "Alameda & Bay Farm Island",
        "region": "Alameda",
        "bbox": (-122.335, 37.718, -122.225, 37.792),
        "station": "9414750",
        "station_name": "Alameda",
        "events": [
            {"date": "2026-01-03", "label": "Jan 3, 2026: king tide + storm",
             "report": "Shoreline Drive photographed under water (California King Tides Project).",
             "roads": ["Shoreline Drive"], "sources": ["https://coastal.ca.gov/kingtides/gallery.html"]},
            {"date": "2026-11-24", "label": "Nov 24, 2026",
             "report": "City officials: Alameda escaped king tide flooding.", "roads": [], "expect_dry": True,
             "sources": ["https://kioncentralcoast.com/news/top-stories/2026/11/24/alameda-escapes-king-tide-flooding-for-now/"]},
        ],
    },
    {"id": "socal", "name": "Balboa Island, Naples, Mission Beach", "region": "Southern California",
     "why": "Held back by thin seawalls that bare-earth lidar removes, so the model floods streets that the walls protect. Needs seawall crest heights."},
]
