/**
 * Sample Groww API response dataset matching official Groww Trade API schemas.
 * Used exclusively when Sample Preview Mode is explicitly triggered by the user.
 */
export function getSampleDashboard() {
  const holdings = [
    {
      isin: 'INE002A01018',
      trading_symbol: 'RELIANCE',
      quantity: 25,
      average_price: 1245.5,
      ltp: 1318.4,
      invested_value: 31137.5,
      current_value: 32960.0,
      unrealised_pnl: 1822.5,
      pnl_percentage: 5.85,
      pledge_quantity: 0,
      demat_locked_quantity: 0,
      groww_locked_quantity: 0,
      repledge_quantity: 0,
      t1_quantity: 5,
      demat_free_quantity: 20,
      corporate_action_additional_quantity: 0,
      active_demat_transfer_quantity: 0,
    },
    {
      isin: 'INE467B01029',
      trading_symbol: 'TCS',
      quantity: 12,
      average_price: 3980.0,
      ltp: 4125.75,
      invested_value: 47760.0,
      current_value: 49509.0,
      unrealised_pnl: 1749.0,
      pnl_percentage: 3.66,
      pledge_quantity: 2,
      demat_locked_quantity: 0,
      groww_locked_quantity: 0,
      repledge_quantity: 0,
      t1_quantity: 0,
      demat_free_quantity: 10,
      corporate_action_additional_quantity: 0,
      active_demat_transfer_quantity: 0,
    },
    {
      isin: 'INE040A01034',
      trading_symbol: 'HDFCBANK',
      quantity: 30,
      average_price: 1692.25,
      ltp: 1664.8,
      invested_value: 50767.5,
      current_value: 49944.0,
      unrealised_pnl: -823.5,
      pnl_percentage: -1.62,
      pledge_quantity: 0,
      demat_locked_quantity: 0,
      groww_locked_quantity: 5,
      repledge_quantity: 0,
      t1_quantity: 0,
      demat_free_quantity: 25,
      corporate_action_additional_quantity: 0,
      active_demat_transfer_quantity: 0,
    },
    {
      isin: 'INE009A01021',
      trading_symbol: 'INFY',
      quantity: 18,
      average_price: 1785.0,
      ltp: 1862.35,
      invested_value: 32130.0,
      current_value: 33522.3,
      unrealised_pnl: 1392.3,
      pnl_percentage: 4.33,
      pledge_quantity: 0,
      demat_locked_quantity: 0,
      groww_locked_quantity: 0,
      repledge_quantity: 0,
      t1_quantity: 0,
      demat_free_quantity: 18,
      corporate_action_additional_quantity: 0,
      active_demat_transfer_quantity: 0,
    },
  ];

  const positions = [
    {
      trading_symbol: 'INFY',
      exchange: 'NSE',
      segment: 'CASH',
      product: 'MIS',
      credit_quantity: 20,
      credit_price: 1852.0,
      debit_quantity: 0,
      debit_price: 0,
      net_quantity: 20,
      carry_forward_credit_quantity: 0,
      carry_forward_credit_price: 0,
      carry_forward_debit_quantity: 0,
      carry_forward_debit_price: 0,
      realised_pnl: 0,
      unrealised_pnl: 207.0,
    },
    {
      trading_symbol: 'NIFTY26DEC24500CE',
      exchange: 'NSE',
      segment: 'FNO',
      product: 'NRML',
      credit_quantity: 75,
      credit_price: 142.5,
      debit_quantity: 0,
      debit_price: 0,
      net_quantity: 75,
      carry_forward_credit_quantity: 75,
      carry_forward_credit_price: 142.5,
      carry_forward_debit_quantity: 0,
      carry_forward_debit_price: 0,
      realised_pnl: 640.0,
      unrealised_pnl: 1185.0,
    },
  ];

  const orders = [
    {
      groww_order_id: 'GMK39038RDT490CCVRO',
      order_reference_id: 'GT-1001-RELIANCE',
      trading_symbol: 'RELIANCE',
      exchange: 'NSE',
      segment: 'CASH',
      transaction_type: 'BUY',
      order_type: 'LIMIT',
      product: 'CNC',
      validity: 'DAY',
      quantity: 5,
      filled_quantity: 5,
      remaining_quantity: 0,
      price: 1312.0,
      trigger_price: 0,
      average_fill_price: 1311.5,
      order_status: 'EXECUTED',
      remark: 'Order executed on NSE',
      created_at: new Date(Date.now() - 7200_000).toISOString(),
    },
    {
      groww_order_id: 'GMK39038RDT490OPNHDF',
      order_reference_id: 'GT-1002-HDFCBANK',
      trading_symbol: 'HDFCBANK',
      exchange: 'NSE',
      segment: 'CASH',
      transaction_type: 'SELL',
      order_type: 'LIMIT',
      product: 'CNC',
      validity: 'DAY',
      quantity: 5,
      filled_quantity: 0,
      remaining_quantity: 5,
      price: 1690.0,
      trigger_price: 0,
      average_fill_price: 0,
      order_status: 'OPEN',
      remark: 'Pending limit order at exchange',
      created_at: new Date(Date.now() - 3600_000).toISOString(),
    },
    {
      groww_order_id: 'GMK39038RDT490FNO09',
      order_reference_id: 'GT-1003-NIFTYCE',
      trading_symbol: 'NIFTY26DEC24500CE',
      exchange: 'NSE',
      segment: 'FNO',
      transaction_type: 'BUY',
      order_type: 'MARKET',
      product: 'NRML',
      validity: 'DAY',
      quantity: 75,
      filled_quantity: 75,
      remaining_quantity: 0,
      price: 0,
      trigger_price: 0,
      average_fill_price: 142.5,
      order_status: 'EXECUTED',
      remark: 'Filled at market',
      created_at: new Date(Date.now() - 5400_000).toISOString(),
    },
  ];

  const user = {
    vendor_user_id: '2a8b7e4f-8359-4a12-b0bf-2ff9724b1e46',
    ucc: 'SAMPLE-8910',
    nse_enabled: true,
    bse_enabled: true,
    ddpi_enabled: true,
    active_segments: ['CASH', 'FNO'],
  };

  const margins = {
    clear_cash: 148500.0,
    net_margin_used: 38250.0,
    brokerage_and_charges: 184.5,
    collateral_used: 12000.0,
    collateral_available: 45000.0,
    adhoc_margin: 0,
    fno_margin_details: {
      net_fno_margin_used: 22400.0,
      span_margin_used: 14000.0,
      exposure_margin_used: 8400.0,
      future_balance_available: 82000.0,
      option_buy_balance_available: 148500.0,
      option_sell_balance_available: 74000.0,
    },
    equity_margin_details: {
      net_equity_margin_used: 15850.0,
      cnc_margin_used: 9200.0,
      mis_margin_used: 6650.0,
      cnc_balance_available: 148500.0,
      mis_balance_available: 132650.0,
    },
  };

  const liveLtpMap = {
    NSE_RELIANCE: 1318.4,
    NSE_TCS: 4125.75,
    NSE_HDFCBANK: 1664.8,
    NSE_INFY: 1862.35,
  };

  return {
    isSamplePreview: true,
    previewBanner:
      'Sample Preview Mode — Simulated MONEY API dataset for layout inspection. Connect your TOTP Secret or daily Access Token for live MONEY data.',
    fetchedAt: new Date().toISOString(),
    user,
    margins,
    holdings,
    positions,
    orders,
    liveLtpMap,
    endpointStatus: {
      user: { ok: true, error: null },
      margins: { ok: true, error: null },
      holdings: { ok: true, error: null },
      positionsCash: { ok: true, error: null },
      positionsFno: { ok: true, error: null },
      orders: { ok: true, error: null },
      holdingsLtp: { ok: true, error: null },
    },
    rawResponses: {
      user: { status: 'SUCCESS', payload: user },
      margins: { status: 'SUCCESS', payload: margins },
      holdings: { status: 'SUCCESS', payload: { holdings } },
      positions: { status: 'SUCCESS', payload: { positions } },
      orders: { status: 'SUCCESS', payload: { orders } },
      holdingsLtp: { status: 'SUCCESS', payload: liveLtpMap },
    },
  };
}

export function getSampleQuote(tradingSymbol = 'RELIANCE', exchange = 'NSE', segment = 'CASH') {
  return {
    isSamplePreview: true,
    status: 'SUCCESS',
    symbol: tradingSymbol,
    exchange,
    segment,
    payload: {
      last_price: 1318.4,
      average_price: 1311.2,
      day_change: 14.65,
      day_change_perc: 1.12,
      upper_circuit_limit: 1434.1,
      lower_circuit_limit: 1173.4,
      volume: 6428910,
      total_buy_quantity: 482150,
      total_sell_quantity: 391040,
      week_52_high: 1608.8,
      week_52_low: 1156.0,
      ohlc_parsed: {
        open: 1304.0,
        high: 1323.5,
        low: 1299.1,
        close: 1303.75,
      },
      depth: {
        buy: [
          { price: 1318.35, quantity: 420 },
          { price: 1318.2, quantity: 1180 },
          { price: 1318.0, quantity: 2650 },
          { price: 1317.75, quantity: 910 },
          { price: 1317.5, quantity: 3100 },
        ],
        sell: [
          { price: 1318.45, quantity: 310 },
          { price: 1318.6, quantity: 840 },
          { price: 1318.85, quantity: 1920 },
          { price: 1319.0, quantity: 2400 },
          { price: 1319.25, quantity: 1550 },
        ],
      },
    },
  };
}

export function getSampleCandles(tradingSymbol = 'RELIANCE', intervalInMinutes = 15) {
  const nowSec = Math.floor(Date.now() / 1000);
  const step = Number(intervalInMinutes) * 60;
  const candles = [];
  let price = 1296;

  for (let i = 29; i >= 0; i--) {
    const ts = nowSec - i * step;
    const wave = Math.sin(i * 0.45) * 4.5 + (29 - i) * 0.65;
    const open = Number(price.toFixed(2));
    const close = Number((1296 + wave).toFixed(2));
    const high = Number((Math.max(open, close) + 2.4).toFixed(2));
    const low = Number((Math.min(open, close) - 2.1).toFixed(2));
    const volume = 95000 + ((i * 17321) % 120000);
    candles.push([ts, open, high, low, close, volume]);
    price = close;
  }

  return {
    isSamplePreview: true,
    status: 'SUCCESS',
    payload: {
      trading_symbol: tradingSymbol,
      interval_in_minutes: Number(intervalInMinutes),
      candles,
    },
  };
}

