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
        # East San Rafael (Francisco Blvd East, Kerner Blvd) is in this box's corner but belongs to the
        # San Rafael area, where it is judged on its own.
        "exclude": [(-122.5012, 37.9440, -122.495, 37.955)],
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


# ---------------------------------------------------------------------------------------------
# Statewide: California's king-tide hotspots, each on its nearest active NOAA water-level gauge.
# Every area is tested automatically (scripts/stats.mjs): on an ordinary high tide (MHHW) real
# streets don't close, so an area where the model closes roads at MHHW is missing walls or gates
# the lidar can't see, and is marked low confidence. Areas with reported closures are also scored.
# `offset_station` gives scenario offsets where the gauge has no record back to 1997.

STATIONS = {
    "9419750": "Crescent City", "9418767": "North Spit (Humboldt Bay)", "9416841": "Arena Cove",
    "9415020": "Point Reyes", "9415144": "Port Chicago", "9415102": "Martinez-Amorco Pier",
    "9414863": "Richmond", "9414290": "San Francisco", "9414750": "Alameda", "9414523": "Redwood City",
    "9413450": "Monterey", "9412110": "Port San Luis", "9411340": "Santa Barbara", "9410840": "Santa Monica",
    "9410678": "Long Beach", "9410660": "Los Angeles", "9410230": "La Jolla", "9410170": "San Diego",
}

GROUPS = ["North Coast", "North Bay", "East Bay", "San Francisco & Peninsula", "South Bay", "Central Coast", "Southern California"]

for _a in AREAS:
    _a["group"] = "North Bay"

# Areas that failed a real-world check keep the reason, and stay visible as low confidence.
for _h in HELD_BACK:
    if _h["id"] in ("sf", "alameda"):
        _a = dict(_h)
        _a["known_issue"] = _a.pop("why")
        _a["group"] = "San Francisco & Peninsula" if _a["id"] == "sf" else "East Bay"
        AREAS.append(_a)

def _A(id, name, region, group, bbox, station, offset_station=None):
    a = {"id": id, "name": name, "region": region, "group": group, "bbox": bbox, "station": station,
         "station_name": STATIONS[station], "events": []}
    if offset_station:
        a["offset_station"] = offset_station
    return a

AREAS += [
    _A("crescent", "Crescent City harbor", "Crescent City", "North Coast", (-124.215, 41.738, -124.165, 41.772), "9419750"),
    _A("eureka", "Eureka waterfront & King Salmon", "Humboldt Bay", "North Coast", (-124.215, 40.745, -124.150, 40.812), "9418767"),
    _A("arcata", "Arcata", "Humboldt Bay", "North Coast", (-124.110, 40.855, -124.065, 40.882), "9418767"),
    _A("stinson", "Stinson Beach & Bolinas", "West Marin", "North Bay", (-122.700, 37.893, -122.630, 37.922), "9415020"),
    _A("sanrafael", "San Rafael Canal District & East San Rafael", "San Rafael", "North Bay", (-122.515, 37.940, -122.470, 37.985), "9414863"),
    _A("novato", "Bel Marin Keys & Hamilton", "Novato", "North Bay", (-122.540, 38.040, -122.480, 38.085), "9414863"),
    _A("vallejo", "Vallejo waterfront & Mare Island", "Vallejo", "North Bay", (-122.290, 38.080, -122.235, 38.125), "9415102", "9415144"),
    _A("richmond", "Marina Bay & Point Richmond", "Richmond", "East Bay", (-122.390, 37.900, -122.335, 37.935), "9414863"),
    _A("oakland", "East Oakland shoreline", "Oakland", "East Bay", (-122.245, 37.715, -122.185, 37.760), "9414750"),
    _A("sanleandro", "San Leandro & Hayward shoreline", "San Leandro", "East Bay", (-122.190, 37.630, -122.130, 37.695), "9414750"),
    _A("burlingame", "Burlingame & Millbrae shoreline", "Burlingame", "San Francisco & Peninsula", (-122.395, 37.575, -122.335, 37.610), "9414750"),
    _A("fostercity", "Foster City & San Mateo shore", "Foster City", "San Francisco & Peninsula", (-122.300, 37.540, -122.240, 37.580), "9414523"),
    _A("redwoodshores", "Redwood Shores & Redwood City", "Redwood City", "South Bay", (-122.260, 37.490, -122.200, 37.535), "9414523"),
    _A("eastpaloalto", "East Palo Alto & Belle Haven", "East Palo Alto", "South Bay", (-122.170, 37.450, -122.110, 37.490), "9414523"),
    _A("alviso", "Alviso & North San Jose", "San Jose", "South Bay", (-122.000, 37.405, -121.945, 37.440), "9414523"),
    _A("mosslanding", "Moss Landing & Elkhorn Slough mouth", "Moss Landing", "Central Coast", (-121.800, 36.785, -121.770, 36.830), "9413450"),
    _A("santacruz", "Santa Cruz Beach Flats & harbor", "Santa Cruz", "Central Coast", (-122.040, 36.955, -121.995, 36.985), "9413450"),
    _A("santabarbara", "Santa Barbara waterfront", "Santa Barbara", "Southern California", (-119.715, 34.395, -119.665, 34.425), "9411340"),
    _A("oxnard", "Oxnard Shores, Hollywood Beach & Silver Strand", "Oxnard", "Southern California", (-119.255, 34.140, -119.205, 34.200), "9411340"),
    _A("venice", "Venice canals & Marina del Rey", "Los Angeles", "Southern California", (-118.480, 33.965, -118.430, 34.000), "9410840"),
    _A("longbeach", "Downtown Long Beach & the shoreline", "Long Beach", "Southern California", (-118.215, 33.755, -118.150, 33.785), "9410678", "9410660"),
    _A("naples", "Naples & Belmont Shore", "Long Beach", "Southern California", (-118.150, 33.745, -118.100, 33.770), "9410678", "9410660"),
    _A("sealbeach", "Seal Beach, Sunset Beach & Huntington Harbour", "Seal Beach", "Southern California", (-118.110, 33.700, -118.040, 33.750), "9410678", "9410660"),
    _A("huntington", "Huntington Beach lowlands", "Huntington Beach", "Southern California", (-118.000, 33.628, -117.945, 33.668), "9410660"),
    _A("balboa", "Balboa Island & Newport", "Newport Beach", "Southern California", (-117.935, 33.592, -117.870, 33.620), "9410660"),
    _A("missionbeach", "Mission Beach & Mission Bay", "San Diego", "Southern California", (-117.260, 32.760, -117.215, 32.800), "9410230"),
    _A("coronado", "Coronado", "Coronado", "Southern California", (-117.200, 32.670, -117.150, 32.705), "9410170"),
    _A("imperialbeach", "Imperial Beach", "Imperial Beach", "Southern California", (-117.140, 32.565, -117.100, 32.595), "9410170"),
]
HELD_BACK = []

# Checked against what really happened at each gauge's highest measured water this fall
# (Oct 27 in Southern California, Nov 24-25 elsewhere). Where the model cut off hundreds of people
# and reports describe something much smaller, the area is low confidence, with the reason.
KNOWN_ISSUES = {
    "novato": ("False alarm at the Nov 25, 2026 peak (2.57 m measured): the model cuts off about 550 people, "
               "but residents and officials reported Bel Marin Keys stayed dry. Its lagoon and levees are run "
               "with gates and pumps the lidar can't see.",
               ["https://localnewsmatters.org/2026/11/25/marin-county-king-tide-flooding/",
                "https://www.pressdemocrat.com/2026/11/28/not-done-yet-marin-officials-tout-flood-protections-while-looking-ahead/"]),
    "eastpaloalto": ("Unconfirmed: at the Nov 25, 2026 peak (2.91 m measured) the model cuts off about 1,000 people, "
                     "but we found no report of flooding in East Palo Alto that day. Levee or tide-gate work the lidar "
                     "doesn't show is the likely reason.",
                     ["https://www.paloaltoonline.com/environment/2026/11/29/levee-gets-first-winter-workout/"]),
    "naples": ("Naples does flood (seepage through the seawall Oct 26, canal water onto the island Nov 25, 2026), "
               "but at the Oct 27 peak (2.39 m measured) the model cuts off about 9,000 people. The aging seawall, "
               "sandbags and pumps aren't in the lidar, so these numbers overstate.",
               ["https://lbpost.com/news/el-nino/thanksgiving-king-tides-naples-sandbages-flooding/"]),
    "balboa": ("Balboa does flood (Newport Beach declared a local emergency for the Oct 26-28, 2026 tides), but at "
               "the Oct 27 peak (2.44 m measured) the model cuts off about 10,800 people. Seawalls, sandbags and "
               "temporary barriers aren't in the lidar, so these numbers overstate.",
               ["https://www.cbsnews.com/losangeles/news/newport-beach-coastal-flooding-balboa-island/",
                "https://voiceofoc.org/2026/11/oc-coast-feels-the-oceans-wrath/"]),
    "missionbeach": ("At the Nov 25, 2026 peak (2.42 m measured) the model cuts off about 2,400 people; reports "
                     "describe limited, minor street flooding, with pumps and sand berms in place. These numbers overstate.",
                     ["https://www.kpbs.org/news/environment/2026/11/26/thanksgiving-king-tide-paired-with-big-waves-produce-limited-flooding-in-san-diego"]),
}
for _a in AREAS:
    if _a["id"] in KNOWN_ISSUES:
        _a["known_issue"], _a["issue_sources"] = KNOWN_ISSUES[_a["id"]]
