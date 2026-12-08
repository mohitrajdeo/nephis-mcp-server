"""Read-only AWS resource inventory and cost estimation."""
import argparse
import datetime as dt
import json
from decimal import Decimal, InvalidOperation


def pages(client, operation, key, **kwargs):
    for page in client.get_paginator(operation).paginate(**kwargs):
        yield from page.get(key, [])


def scan(region, profile=None, days=7, rates=None, aws_pricing=True, hours_per_month=Decimal('730')):
    try:
        import boto3
    except ImportError as exc:
        raise RuntimeError('install nephis[finops] to scan AWS resources') from exc
    if days < 1:
        raise ValueError('days must be positive')
    args = argparse.Namespace(region=region, profile=profile, days=days, rates=rates,
                              aws_pricing=aws_pricing, hours_per_month=hours_per_month)
    session = boto3.Session(profile_name=args.profile, region_name=args.region)
    ec2 = session.client('ec2')
    cloudwatch = session.client('cloudwatch')
    account = session.client('sts').get_caller_identity()['Account']
    volumes = list(pages(ec2, 'describe_volumes', 'Volumes',
                         Filters=[{'Name': 'status', 'Values': ['available']}]))
    addresses = [a for a in ec2.describe_addresses()['Addresses']
                 if not a.get('AssociationId') and not a.get('InstanceId')
                 and not a.get('NetworkInterfaceId')]
    now = dt.datetime.now(dt.timezone.utc)
    start = now - dt.timedelta(days=args.days)
    nat_results = []
    for nat in pages(ec2, 'describe_nat_gateways', 'NatGateways',
                     Filter=[{'Name': 'state', 'Values': ['available']}]):
        queries = [{
                'Id': name.lower(), 'MetricStat': {
                    'Metric': {'Namespace': 'AWS/NATGateway', 'MetricName': name,
                               'Dimensions': [{'Name': 'NatGatewayId', 'Value': nat['NatGatewayId']}]},
                    'Period': 3600, 'Stat': 'Sum'}, 'ReturnData': True,
            } for name in ('BytesInFromSource', 'BytesOutToDestination',
                           'BytesInFromDestination', 'BytesOutToSource')]
        results = []
        for page in cloudwatch.get_paginator('get_metric_data').paginate(
                StartTime=start, EndTime=now, MetricDataQueries=queries):
            results.extend(page['MetricDataResults'])
        complete = (set(r['Id'] for r in results) == set(q['Id'] for q in queries)
                    and all(r.get('StatusCode') == 'Complete' for r in results))
        samples = sum(len(r.get('Values', [])) for r in results)
        total = sum(sum(r.get('Values', [])) for r in results)
        nat_results.append({'nat_gateway_id': nat['NatGatewayId'],
                            'subnet_id': nat.get('SubnetId'),
                            'sum_of_traffic_counters_bytes': total, 'metric_samples': samples,
                            'idle_candidate': complete and samples >= 4 * 24 * args.days and total == 0,
                            'metrics_complete': complete})
    report = {'account_id': account, 'region': args.region,
              'period_start': start.isoformat(), 'period_end': now.isoformat(),
              'unattached_volumes': [{'id': v['VolumeId'], 'size_gib': v['Size'],
                                      'type': v['VolumeType'], 'iops': v.get('Iops'),
                                      'throughput': v.get('Throughput'),
                                      'outpost_arn': v.get('OutpostArn')} for v in volumes],
              'unassociated_addresses': [{'allocation_id': a.get('AllocationId'),
                                          'public_ip': a.get('PublicIp')} for a in addresses],
              'nat_gateways': nat_results,
              'cost_note': 'Cost requires account-specific rates and billing data; no estimate is assumed.'}
    if args.aws_pricing:
        from ._aws_price_catalog import fetch_prices
        if not args.hours_per_month.is_finite() or args.hours_per_month <= 0:
            raise ValueError('--hours-per-month must be positive and finite')
        storage_codes = {'gp3': 'EBS:VolumeUsage.gp3', 'gp2': 'EBS:VolumeUsage.gp2',
                         'io1': 'EBS:VolumeUsage.piops', 'io2': 'EBS:VolumeUsage.io2',
                         'st1': 'EBS:VolumeUsage.st1', 'sc1': 'EBS:VolumeUsage.sc1',
                         'standard': 'EBS:VolumeUsage'}
        performance = ['EBS:VolumeP-IOPS.gp3', 'EBS:VolumeP-Throughput.gp3',
                       'EBS:VolumeP-IOPS.piops', 'EBS:VolumeP-IOPS.io2',
                       'EBS:VolumeP-IOPS.io2.tier2', 'EBS:VolumeP-IOPS.io2.tier3']
        ipv4_code, nat_code = 'PublicIPv4:IdleAddress', 'NatGateway-Hours'
        prices = fetch_prices(session, args.region, list(storage_codes.values()) + performance + [ipv4_code, nat_code])
        missing = []
        total = Decimal(0)
        def price(code, units):
            if code not in prices or prices[code]['unit'] not in units:
                raise KeyError(code)
            return prices[code]['rate']
        for volume in report['unattached_volumes']:
            try:
                typ = volume['type']
                if volume.get('outpost_arn'):
                    raise KeyError('outpost pricing unsupported')
                if typ in ('gp3', 'io1', 'io2') and volume['iops'] is None:
                    raise KeyError('missing IOPS')
                if typ == 'gp3' and volume['throughput'] is None:
                    raise KeyError('missing throughput')
                cost = Decimal(volume['size_gib']) * price(storage_codes[typ], {'GB-Mo', 'GB-Month'})
                iops = Decimal(volume['iops'] or 0)
                if typ == 'gp3':
                    cost += max(Decimal(0), iops - 3000) * price(performance[0], {'IOPS-Mo', 'IOPS-Month'})
                    cost += max(Decimal(0), Decimal(volume['throughput'] or 0) - 125) * price(performance[1], {'MBps-Mo', 'MB/s-Mo', 'MB/s-Month'})
                elif typ == 'io1':
                    cost += iops * price(performance[2], {'IOPS-Mo', 'IOPS-Month'})
                elif typ == 'io2':
                    for quantity, code in ((min(iops, 32000), performance[3]),
                                           (min(max(iops - 32000, 0), 32000), performance[4]),
                                           (max(iops - 64000, 0), performance[5])):
                        if quantity:
                            cost += quantity * price(code, {'IOPS-Mo', 'IOPS-Month'})
                volume['estimated_monthly_usd'] = str(cost)
                total += cost
            except KeyError as exc:
                missing.append({'resource': volume['id'], 'price': str(exc.args[0])})
        for resources, code, key in ((report['unassociated_addresses'], ipv4_code, 'allocation_id'),
                                      ([n for n in report['nat_gateways'] if n['idle_candidate']], nat_code, 'nat_gateway_id')):
            for resource in resources:
                try:
                    cost = args.hours_per_month * price(code, {'Hrs', 'Hrs-Mo', 'Hours'})
                    resource['estimated_monthly_usd'] = str(cost)
                    total += cost
                except KeyError as exc:
                    missing.append({'resource': resource.get(key), 'price': str(exc.args[0])})
        report['estimated_monthly_usd'] = str(total)
        report['estimate_complete'] = not missing
        report['missing_prices'] = missing
        report['price_sources'] = {code: {**entry, 'rate': str(entry['rate'])} for code, entry in prices.items()}
        report['cost_note'] = ('Public on-demand estimate, not the account invoice; excludes discounts, taxes, '
                               'data transfer, NAT processing and other variable charges.')
    if args.rates:
        with open(args.rates, encoding='utf-8') as stream:
            rates = json.load(stream, parse_float=Decimal)
        if rates.get('region') != args.region:
            raise ValueError('rates file region must match --region')
        def number(value):
            try:
                result = Decimal(str(value))
            except (InvalidOperation, ValueError):
                raise ValueError('invalid rate') from None
            if not result.is_finite() or result < 0:
                raise ValueError('rates must be finite nonnegative numbers')
            return result
        try:
            volume_rates = rates['volume_types']
            hours = number(rates['hours_per_month'])
            address_rate = number(rates['unassociated_ipv4_usd_per_hour'])
            nat_rate = number(rates['nat_gateway_usd_per_hour'])
            total = Decimal(0)
            missing = []
            for volume in report['unattached_volumes']:
                spec = volume_rates.get(volume['type'])
                if spec is None:
                    missing.append(volume['id'])
                    continue
                cost = Decimal(volume['size_gib']) * number(spec['usd_per_gib_month'])
                for field, rate_name, included_name in (
                    ('iops', 'usd_per_iops_month', 'included_iops'),
                    ('throughput', 'usd_per_mibps_month', 'included_mibps')):
                    rate = number(spec[rate_name])
                    included = number(spec[included_name])
                    if volume[field] is not None:
                        extra = max(Decimal(0), Decimal(volume[field]) - included)
                        cost += extra * rate
                volume['estimated_monthly_usd'] = str(cost)
                total += cost
            for address in report['unassociated_addresses']:
                cost = hours * address_rate
                address['estimated_monthly_usd'] = str(cost)
                total += cost
            for nat in report['nat_gateways']:
                if nat['idle_candidate']:
                    cost = hours * nat_rate
                    nat['estimated_monthly_usd'] = str(cost)
                    total += cost
            report['estimated_monthly_usd'] = str(total)
            report['missing_volume_rates'] = missing
            report['estimate_complete'] = not missing
            report['cost_note'] = ('Estimate uses operator-supplied rates and excludes taxes, '
                                   'discounts, NAT data processing and other charges. '
                                   'A candidate is not proof that a resource is safe to remove.')
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError('invalid rates file: ' + str(exc)) from exc
    return report
