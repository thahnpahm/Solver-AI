#!/usr/bin/env python3
"""
Independent Mathematical Verification Script for Chapters 68 & 69
Wayne Winston - Microsoft Excel Data Analysis and Business Modeling (7th Edition)
Uses scipy.optimize.milp (HiGHS) to solve and verify every problem in Ch 68 & Ch 69.
"""

import numpy as np
from scipy.optimize import milp, LinearConstraint, Bounds


def solve_model(sense, c, A_rows, lhs_list, rhs_list, integrality=None, lb=None, ub=None):
    c_arr = np.array(c, dtype=float)
    if sense == "max":
        c_obj = -c_arr
    else:
        c_obj = c_arr

    n = len(c_arr)
    if lb is None:
        lb_arr = np.zeros(n, dtype=float)
    else:
        lb_arr = np.array(lb, dtype=float)
    if ub is None:
        ub_arr = np.full(n, np.inf, dtype=float)
    else:
        ub_arr = np.array(ub, dtype=float)

    bounds = Bounds(lb_arr, ub_arr)
    constraints = []
    if len(A_rows) > 0:
        A_mat = np.array(A_rows, dtype=float)
        constraints.append(LinearConstraint(A_mat, np.array(lhs_list, dtype=float), np.array(rhs_list, dtype=float)))

    res = milp(c=c_obj, integrality=integrality, bounds=bounds, constraints=constraints)
    if not res.success:
        raise RuntimeError(f"MILP failed: {res.message}")
    obj = float(np.dot(c_arr, res.x))
    return obj, res.x


def build_5day_shift_matrix():
    """row d = day (0=Mon..6=Sun), col s = shift start day (0=Mon..6=Sun). Works 5 consecutive days."""
    M = np.zeros((7, 7), dtype=int)
    for s in range(7):
        for k in range(5):
            M[(s + k) % 7, s] = 1
    return M


def build_6day_shift_matrix():
    """row d = day (0=Mon..6=Sun), col s = shift start day (0=Mon..6=Sun). Works 6 consecutive days."""
    M = np.zeros((7, 7), dtype=int)
    for s in range(7):
        for k in range(6):
            M[(s + k) % 7, s] = 1
    return M


def verify_chapter_68():
    print("=" * 72)
    print("CHAPTER 68: WORKFORCE SCHEDULING (VERIFIED WITH SCIPY.OPTIMIZE.MILP)")
    print("=" * 72)

    days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    bank24_req = [17, 13, 15, 17, 9, 9, 12]
    M5 = build_5day_shift_matrix()

    # 1. Ex 68.1: Bank 24 Workforce Scheduling (Bank24.xlsx)
    obj_ex1, x_ex1 = solve_model(
        sense="min",
        c=[1] * 7,
        A_rows=M5.tolist(),
        lhs_list=bank24_req,
        rhs_list=[np.inf] * 7,
        integrality=[1] * 7,
    )
    print(f"[ch68-ex1] Ex 68.1 Bank 24 Min Employees: {obj_ex1:.0f}")
    print(f"           Schedule: {dict(zip(days, [int(round(v)) for v in x_ex1]))}")

    # 2. Prob 68.1: Bank 24 Maximize Weekend Days Off (22 Employees)
    # Shift starting Mon -> Sat,Sun off (2); Tue -> Sun,Mon off (1); Wed..Sat -> 0; Sun -> Fri,Sat off (1)
    weekend_off = [2, 1, 0, 0, 0, 0, 1]
    A_p1 = M5.tolist() + [[1] * 7]
    lhs_p1 = bank24_req + [22]
    rhs_p1 = [np.inf] * 7 + [22]
    obj_p1, x_p1 = solve_model(
        sense="max",
        c=weekend_off,
        A_rows=A_p1,
        lhs_list=lhs_p1,
        rhs_list=rhs_p1,
        integrality=[1] * 7,
    )
    print(f"[ch68-p1]  Prob 68.1 Bank 24 Max Weekend Days Off (22 emp): {obj_p1:.0f}")
    print(f"           Schedule: {dict(zip(days, [int(round(v)) for v in x_p1]))}")

    # 3. Prob 68.2: Bank 24 Scheduling with Overtime
    # 7 regular shifts ($750/wk) + 7 overtime 6-day shifts ($1,100/wk)
    M6 = build_6day_shift_matrix()
    A_p2 = np.hstack([M5, M6]).tolist()
    c_p2 = [750] * 7 + [1100] * 7
    obj_p2, x_p2 = solve_model(
        sense="min",
        c=c_p2,
        A_rows=A_p2,
        lhs_list=bank24_req,
        rhs_list=[np.inf] * 7,
        integrality=[1] * 14,
    )
    print(f"[ch68-p2]  Prob 68.2 Bank 24 Overtime Min Weekly Payroll: ${obj_p2:,.2f}")
    print(f"           Regular:  {dict(zip(days, [int(round(v)) for v in x_p2[:7]]))}")
    print(f"           Overtime: {dict(zip(days, [int(round(v)) for v in x_p2[7:]]))}")

    # 4. Prob 68.3: Airline Reservation Operators (6-hr shifts vs 4-hr demand blocks)
    # Mode A (strictSubInterval=1): Every sub-interval in 4am-8am (4-6am S1, 6-8am S2) >= 16, and 4pm-8pm (4-6pm S3, 6-8pm S4) >= 68
    A_p3_strict = [
        [1, 0, 0, 0],  # 00-04 >= 12
        [1, 0, 0, 0],  # 04-06 >= 16
        [0, 1, 0, 0],  # 06-08 >= 16
        [0, 1, 0, 0],  # 08-12 >= 22
        [0, 0, 1, 0],  # 12-16 >= 30
        [0, 0, 1, 0],  # 16-18 >= 68
        [0, 0, 0, 1],  # 18-20 >= 68
        [0, 0, 0, 1],  # 20-24 >= 22
    ]
    req_p3_strict = [12, 16, 16, 22, 30, 68, 68, 22]
    obj_p3_strict, x_p3_strict = solve_model(
        sense="min",
        c=[1, 1, 1, 1],
        A_rows=A_p3_strict,
        lhs_list=req_p3_strict,
        rhs_list=[np.inf] * 8,
        integrality=[1] * 4,
    )
    # Mode B (strictSubInterval=0): Shift overlap sum table (S1+S2 >= 16 for 04-08, S3+S4 >= 68 for 16-20)
    A_p3_overlap = [
        [1, 0, 0, 0],  # 00-04 >= 12
        [1, 1, 0, 0],  # 04-08 >= 16
        [0, 1, 0, 0],  # 08-12 >= 22
        [0, 0, 1, 0],  # 12-16 >= 30
        [0, 0, 1, 1],  # 16-20 >= 68
        [0, 0, 0, 1],  # 20-24 >= 22
    ]
    req_p3_overlap = [12, 16, 22, 30, 68, 22]
    obj_p3_ov, x_p3_ov = solve_model(
        sense="min",
        c=[1, 1, 1, 1],
        A_rows=A_p3_overlap,
        lhs_list=req_p3_overlap,
        rhs_list=[np.inf] * 6,
        integrality=[1] * 4,
    )
    print(f"[ch68-p3]  Prob 68.3 Airline Operators (Strict continuous): {obj_p3_strict:.0f} -> {[int(round(v)) for v in x_p3_strict]}")
    print(f"           Prob 68.3 Airline Operators (Overlap sum mode):  {obj_p3_ov:.0f} -> {[int(round(v)) for v in x_p3_ov]}")

    # 5. Prob 68.4: TV Show Ad Media Selection (Figure 68-4)
    shows = [
        "Modern Family",
        "Sunday Night Football",
        "The Simpsons",
        "SportsCenter",
        "Homeland",
        "Rachael Ray",
        "CNN",
        "Law & Order",
    ]
    # Costs in $1,000s; viewers in millions: [M18-35, M36-55, M55+, F18-35, F36-55, F55+]
    ad_costs_k = [160, 100, 80, 9, 13, 15, 8, 140]
    viewers_by_show = np.array([
        [6.0, 3.0, 1.0, 9.0, 4.0, 2.0],  # Modern Family ($160k)
        [6.0, 5.0, 3.0, 1.0, 1.0, 1.0],  # Sunday Night Football ($100k)
        [5.0, 2.0, 0.0, 4.0, 2.0, 0.0],  # The Simpsons ($80k)
        [0.5, 0.5, 0.3, 0.1, 0.1, 0.0],  # SportsCenter ($9k)
        [0.7, 0.2, 0.0, 0.9, 0.1, 0.0],  # Homeland ($13k)
        [0.1, 0.1, 0.0, 0.6, 1.3, 0.4],  # Rachael Ray ($15k)
        [0.1, 0.2, 0.3, 0.1, 0.2, 0.3],  # CNN ($8k)
        [3.0, 5.0, 4.0, 3.0, 5.0, 4.0],  # Law & Order ($140k)
    ])
    demo_goals = [60, 60, 28, 60, 60, 28]
    obj_p4_int, x_p4_int = solve_model(
        sense="min",
        c=ad_costs_k,
        A_rows=viewers_by_show.T.tolist(),
        lhs_list=demo_goals,
        rhs_list=[np.inf] * 6,
        integrality=[1] * len(shows),
    )
    obj_p4_lp, _ = solve_model(
        sense="min",
        c=ad_costs_k,
        A_rows=viewers_by_show.T.tolist(),
        lhs_list=demo_goals,
        rhs_list=[np.inf] * 6,
        integrality=None,
    )
    print(f"[ch68-p4]  Prob 68.4 TV Ad Media Min Cost (Integer): ${obj_p4_int:,.2f}k (${obj_p4_int*1000:,.0f}), LP: ${obj_p4_lp:,.2f}k")
    print(f"           Ads bought: { {s: int(round(v)) for s, v in zip(shows, x_p4_int) if round(v) > 0} }")

    # 6. Prob 68.5: Pine Valley Credit Union Tellers (8am-6pm)
    pv_req = [4, 8, 6, 4, 9, 8, 5, 4, 4, 5]
    ft1 = [1, 1, 1, 1, 0, 1, 1, 1, 1, 0]  # 8-5, lunch 12-1 off, $300
    ft2 = [0, 1, 1, 1, 1, 0, 1, 1, 1, 1]  # 9-6, lunch 1-2 off, $300
    pt  = [0, 0, 1, 1, 1, 1, 0, 0, 0, 0]  # 10-2, $60, max 4
    A_p5 = np.column_stack([ft1, ft2, pt]).tolist()
    obj_p5, x_p5 = solve_model(
        sense="min",
        c=[300, 300, 60],
        A_rows=A_p5,
        lhs_list=pv_req,
        rhs_list=[np.inf] * 10,
        integrality=[1, 1, 1],
        lb=[0, 0, 0],
        ub=[np.inf, np.inf, 4],
    )
    print(f"[ch68-p5]  Prob 68.5 Pine Valley Credit Union Min Daily Cost: ${obj_p5:,.2f}")
    print(f"           FT1 (8-5)={int(round(x_p5[0]))}, FT2 (9-6)={int(round(x_p5[1]))}, PT (10-2)={int(round(x_p5[2]))}")

    # 7. Prob 68.6: Houston Credit Union Tellers (9am-5pm, Figure 68-5)
    houston_req = [12, 7, 13, 15, 11, 10, 6, 7]
    h_ft = [1, 1, 1, 1, 1, 1, 1, 1]  # 9am-5pm (no lunch), $200
    h_pt = [0, 0, 1, 1, 0, 0, 0, 0]  # 11am-1pm, $80
    A_p6 = np.column_stack([h_ft, h_pt]).tolist()
    obj_p6, x_p6 = solve_model(
        sense="min",
        c=[200, 80],
        A_rows=A_p6,
        lhs_list=houston_req,
        rhs_list=[np.inf] * 8,
        integrality=[1, 1],
    )
    print(f"[ch68-p6]  Prob 68.6 Houston Credit Union Min Daily Cost: ${obj_p6:,.2f}")
    print(f"           FT (9-5)={int(round(x_p6[0]))}, PT (11-1)={int(round(x_p6[1]))}")


def solve_transportation(costs, supply, demand, exact_cost=None):
    m, n = len(supply), len(demand)
    c = [costs[i][j] for i in range(m) for j in range(n)]
    A_rows = []
    lhs_list = []
    rhs_list = []

    # Supply constraints: sum_j x_{i,j} <= supply[i]
    for i in range(m):
        row = [0.0] * (m * n)
        for j in range(n):
            row[i * n + j] = 1.0
        A_rows.append(row)
        lhs_list.append(-np.inf)
        rhs_list.append(supply[i])

    # Demand constraints: sum_i x_{i,j} >= demand[j]
    for j in range(n):
        row = [0.0] * (m * n)
        for i in range(m):
            row[i * n + j] = 1.0
        A_rows.append(row)
        lhs_list.append(demand[j])
        rhs_list.append(np.inf)

    if exact_cost is not None:
        A_rows.append(c[:])
        lhs_list.append(exact_cost)
        rhs_list.append(exact_cost)
        # Dummy 0 objective or minimize total units shipped so cost = exact_cost
        _, x = solve_model("min", [0.0] * (m * n), A_rows, lhs_list, rhs_list)
        actual_cost = float(np.dot(c, x))
        return actual_cost, x.reshape((m, n))

    obj, x = solve_model("min", c, A_rows, lhs_list, rhs_list)
    return obj, x.reshape((m, n))


def verify_chapter_69():
    print("\n" + "=" * 72)
    print("CHAPTER 69: TRANSPORTATION / DISTRIBUTION (VERIFIED WITH SCIPY)")
    print("=" * 72)

    drug_costs = [
        [5.00, 3.50, 4.20, 2.20],  # LA
        [3.20, 2.60, 1.80, 4.80],  # Atlanta
        [2.50, 3.10, 3.30, 5.40],  # NYC
    ]
    drug_supply = [10000, 12000, 14000]
    drug_demand = [9000, 6000, 6000, 13000]

    # 1. Ex 69.1: Drug Company Production & Distribution (Transport.xlsx)
    obj_ex1, mat_ex1 = solve_transportation(drug_costs, drug_supply, drug_demand)
    print(f"[ch69-ex1] Ex 69.1 Drug Distribution Min Cost: ${obj_ex1:,.2f}")
    print(f"           Shipments:\n{np.round(mat_ex1, 1)}")

    # 2. Prob 69.1: Power Grid Transmission (Chicago, Dallas, Miami -> 5 Cities)
    # Distances (miles): [Boston, Chicago, Dallas, LA, Miami]
    distances = [
        [983, 0, 1205, 2112, 1390],     # Chicago
        [1815, 1205, 0, 801, 1332],     # Dallas
        [1539, 1390, 1369, 2757, 0],    # Miami
    ]
    # Cost: $4 per 1,000 kWh per 100 miles => $0.00004 per kWh-mile
    # Supply: 70,000 kWh each; Demand: 40,000 kWh each
    power_unit_costs = [[d * 0.00004 for d in row] for row in distances]
    obj_p1, mat_p1 = solve_transportation(
        power_unit_costs,
        [70000, 70000, 70000],
        [40000, 40000, 40000, 40000, 40000],
    )
    print(f"[ch69-p1]  Prob 69.1 Power Grid Min Cost: ${obj_p1:,.2f}")
    print(f"           Shipments (kWh):\n{np.round(mat_p1, 1)}")

    # 3. Prob 69.2: Drug Distribution Sensitivity (Updated West Demand = 15,000; also check 13,000 & 11,000)
    obj_p2_15k, mat_p2_15k = solve_transportation(drug_costs, drug_supply, [9000, 6000, 6000, 15000])
    obj_p2_11k, _ = solve_transportation(drug_costs, drug_supply, [9000, 6000, 6000, 11000])
    print(f"[ch69-p2]  Prob 69.2 Drug Sensitivity (West=15,000, +2,000 increase): ${obj_p2_15k:,.2f} (West=13k: ${obj_ex1:,.2f}, West=11k: ${obj_p2_11k:,.2f})")

    # 4. Prob 69.3: After-Tax Global Drug Profit Maximization (6 Plants x 6 Markets)
    prices = [45, 40, 38, 36, 39, 34]
    tax_rates = [0.31, 0.40, 0.20, 0.40, 0.35, 0.18]
    prod_costs = [8, 7, 6, 9, 7, 7]
    demands_m = [1, 2, 3, 4, 5, 6]  # millions
    capacities_m = [6, 6, 6, 6, 6, 6]  # millions
    ship_6x6 = [
        [3, 4, 5, 6, 7, 8],
        [5, 2, 6, 9, 10, 11],
        [4, 3, 1, 6, 8, 6],
        [5, 5, 7, 2, 5, 5],
        [6, 9, 6, 5, 3, 7],
        [7, 7, 8, 9, 10, 4],
    ]
    unit_profit = [
        [(prices[j] - prod_costs[i] - ship_6x6[i][j]) * (1.0 - tax_rates[i]) for j in range(6)]
        for i in range(6)
    ]
    c_p3 = [unit_profit[i][j] for i in range(6) for j in range(6)]
    A_p3, lhs_p3, rhs_p3 = [], [], []
    # Plant capacities <= 6M
    for i in range(6):
        row = [0.0] * 36
        for j in range(6):
            row[i * 6 + j] = 1.0
        A_p3.append(row)
        lhs_p3.append(-np.inf)
        rhs_p3.append(capacities_m[i])
    # Market demands <= demand[j]
    for j in range(6):
        row = [0.0] * 36
        for i in range(6):
            row[i * 6 + j] = 1.0
        A_p3.append(row)
        lhs_p3.append(-np.inf)
        rhs_p3.append(demands_m[j])
    obj_p3, x_p3 = solve_model("max", c_p3, A_p3, lhs_p3, rhs_p3)
    print(f"[ch69-p3]  Prob 69.3 Global Drug Max After-Tax Profit: ${obj_p3:,.4f}M (${obj_p3*1e6:,.0f})")
    print(f"           Shipments (M units):\n{np.round(x_p3.reshape((6, 6)), 2)}")

    # 5. Prob 69.4: California Water Distribution & Shortage Cost Minimization
    # Supply: N=120, C=120, S=40 (total 280 B gal); Demand: 100 each (total 300 B gal)
    # 9 shipping vars x_{i,j} + 3 shortage vars s_j
    water_ship = [
        [5000, 7000, 10000],
        [7000, 5000, 6000],
        [10000, 6000, 5000],
    ]
    shortage_cost = [6000, 5500, 9000]
    water_supply = [120, 120, 40]
    water_demand = [100, 100, 100]
    c_p4 = [water_ship[i][j] for i in range(3) for j in range(3)] + shortage_cost
    A_p4, lhs_p4, rhs_p4 = [], [], []
    # Supply <= capacity
    for i in range(3):
        row = [0.0] * 12
        for j in range(3):
            row[i * 3 + j] = 1.0
        A_p4.append(row)
        lhs_p4.append(-np.inf)
        rhs_p4.append(water_supply[i])
    # Shipped to j + shortage_j >= 100
    for j in range(3):
        row = [0.0] * 12
        for i in range(3):
            row[i * 3 + j] = 1.0
        row[9 + j] = 1.0
        A_p4.append(row)
        lhs_p4.append(water_demand[j])
        rhs_p4.append(np.inf)
    obj_p4, x_p4 = solve_model("min", c_p4, A_p4, lhs_p4, rhs_p4)
    print(f"[ch69-p4]  Prob 69.4 CA Water Min Shipping + Shortage Cost: ${obj_p4:,.2f}")
    print(f"           Water Shipped (B gal):\n{np.round(x_p4[:9].reshape((3, 3)), 1)}")
    print(f"           Shortages (N, C, S): {np.round(x_p4[9:], 1)}")

    # 6. Prob 69.5: Hardware Store Riding Mowers (Figure 69-3)
    mower_costs = [
        [1.00, 7.00, 5.00, 6.00],   # Houston
        [7.00, 1.50, 10.00, 9.00],  # Dallas
        [8.00, 10.00, 2.00, 4.00],  # San Antonio
    ]
    obj_p5, mat_p5 = solve_transportation(mower_costs, [50, 50, 50], [35, 35, 35, 35])
    print(f"[ch69-p5]  Prob 69.5 Riding Mowers Min Cost: ${obj_p5:,.2f}")
    print(f"           Shipments:\n{np.round(mat_p5, 1)}")

    # 7. Prob 69.6: AutoSum (Alt + =) Interactive Transportation Demonstration
    print(f"[ch69-p6]  Prob 69.6 AutoSum Demo (solves Transport.xlsx grid = ${obj_ex1:,.2f} + AutoSum formula guide)")

    # 8. Prob 69.7: Solver 'Value Of' Target Cost = $90,000
    obj_p7, mat_p7 = solve_transportation(drug_costs, drug_supply, drug_demand, exact_cost=90000.0)
    print(f"[ch69-p7]  Prob 69.7 Solver 'Value Of' Target Cost: ${obj_p7:,.2f}")
    print(f"           Feasible $90,000 Shipments:\n{np.round(mat_p7, 2)}")


if __name__ == "__main__":
    verify_chapter_68()
    verify_chapter_69()
