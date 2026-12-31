# Signage languages for LEED v5

A map tool with two views of the people around a site:

- **Languages:** the languages spoken by more than 5% of people, for the signage strategy in the LEED v5 Accessibility and Inclusion credit.
- **Age:** the share of people in seven age groups, compared with the US.

Live at https://rjaia.com/languages/. Every push to `main` publishes the `site` folder there.

## Run it

    npm start

Then open http://localhost:5173. The site itself is the `site` folder. It is plain static files, so any static web host can serve it. There is no API key, account or database.

It needs an internet connection for the background map (OpenFreeMap) and address search (Photon and the Census geocoder). The Census figures and boundaries are stored in `site/data`.

## Data

- ACS 5-year 2020–2024, table C16001: language spoken at home, people aged 5+, by ZIP Code Tabulation Area and tract.
- ACS 5-year 2020–2024, table B16001, by PUMA: used only to estimate what is inside grouped languages.
- ACS 5-year 2020–2024, table B01001: age by tract and ZIP Code Tabulation Area.
- Census cartographic boundary files, 1:500,000.

## Update to a new ACS release

1. Put these in one folder, unzipped:
   - `acsdt5y<YEAR>-c16001.dat`, `-b16001.dat` and `-b01001.dat`, renamed `c16001.dat`, `b16001.dat` and `b01001.dat`, from https://www2.census.gov/programs-surveys/acs/summary_file/
   - `cb_<YEAR>_us_tract_500k`, `cb_2020_us_zcta520_500k` and `cb_2020_us_puma20_500k` (.shp and .dbf), from https://www2.census.gov/geo/tiger/
2. Change `YEAR` in `scripts/build-data.mjs`, and the years in `ACS` in `site/app.js`.
3. Run `npm install`, delete `site/data`, then run `npm run build-data -- <folder> zip`, then `tract`, `detail` and `age`, with `age` last. The build stops if grouped languages or age groups do not add up to the Census totals.
