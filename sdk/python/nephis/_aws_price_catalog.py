"""On-demand AWS price catalog lookup for the resource scanner."""
import json
from decimal import Decimal


def fetch_prices(session, region, usage_codes):
    """Return unambiguous non-tiered rates keyed by AWS usage-code suffix.

    Products with multiple prices or non-flat dimensions are omitted rather
    than choosing a rate without enough information.
    """
    pricing = session.client('pricing', region_name='us-east-1')
    requested = set(usage_codes)
    matches = {code: [] for code in requested}
    paginator = pricing.get_paginator('get_products')
    for page in paginator.paginate(ServiceCode='AmazonEC2',
            Filters=[{'Type': 'TERM_MATCH', 'Field': 'regionCode', 'Value': region}],
            FormatVersion='aws_v1'):
        for raw in page['PriceList']:
            item = json.loads(raw)
            attrs = item.get('product', {}).get('attributes', {})
            usage = attrs.get('usagetype', '')
            for code in requested:
                if usage != code and not usage.endswith('-' + code):
                    continue
                for offer in item.get('terms', {}).get('OnDemand', {}).values():
                    for dimension in offer.get('priceDimensions', {}).values():
                        if dimension.get('beginRange') != '0' or dimension.get('endRange') != 'Inf':
                            continue
                        usd = dimension.get('pricePerUnit', {}).get('USD')
                        if usd is not None:
                            matches[code].append({'rate': Decimal(usd),
                                                  'unit': dimension.get('unit'),
                                                  'sku': item['product'].get('sku'),
                                                  'usage_type': usage,
                                                  'effective_date': offer.get('effectiveDate')})
    result = {}
    for code, entries in matches.items():
        unique = {(x['rate'], x['unit']) for x in entries}
        if len(unique) == 1:
            result[code] = entries[0]
    return result
